// Build a portable Windows client on Windows or macOS. Only the explicitly
// enumerated runtime, application files and licenses enter the release ZIP.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'

process.chdir(resolve(import.meta.dirname, '..'))
const win = process.platform === 'win32'
const { values: options } = parseArgs({
  options: {
    arch: { type: 'string', default: win ? process.arch : 'x64' },
    check: { type: 'boolean' },
  },
})
const { arch } = options
if (!['x64', 'arm64'].includes(arch)) throw Error('Expected --arch x64 or --arch arm64')
const { version } = JSON.parse(readFileSync('package.json'))
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid release version')
const zip = 'OK-Harness-' + version + '-win-' + arch + '.zip'
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const out = resolve('build')
mkdirSync(out, { recursive: true })
const stage = mkdtempSync(join(out, '.okh-win-'))
const app = join(stage, 'OK Harness')
const run = (exe, args, vars = {}) =>
  execFileSync(exe, args, {
    cwd: process.cwd(),
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, ...vars },
  })
const powershell = (script, vars = {}) =>
  run(
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; " + script],
    vars,
  )
const copy = (src, dest) => {
  if (!lstatSync(src).isFile()) throw Error('Expected an ordinary file: ' + src)
  copyFileSync(src, join(app, dest))
}

async function runtime() {
  // Pinned from https://nodejs.org/dist/v24.18.0/SHASUMS256.txt.
  const expected = {
    x64: '0ae68406b42d7725661da979b1403ec9926da205c6770827f33aac9d8f26e821',
    arm64: 'f274669adb93b1fd0fbf8f21fd078609e9dcc84333d4f2718d2dde3f9a161a01',
  }[arch]
  const id = 'node-v24.18.0-win-' + arch
  const cache = join(out, 'windows-runtime')
  mkdirSync(cache, { recursive: true })
  const archive = join(cache, id + '.zip')
  if (!existsSync(archive)) {
    const result = await fetch('https://nodejs.org/dist/v24.18.0/' + id + '.zip', {
      signal: AbortSignal.timeout(180000),
    })
    if (!result.ok) throw Error('Node download failed: ' + result.status)
    const temp = join(stage, 'node.zip')
    writeFileSync(temp, new Uint8Array(await result.arrayBuffer()))
    if (sha(temp) !== expected) throw Error('Downloaded Node archive checksum mismatch')
    renameSync(temp, archive)
  }
  if (sha(archive) !== expected) throw Error('Cached Node archive checksum mismatch: ' + archive)
  const dest = join(app, 'runtime')
  mkdirSync(dest)
  if (win) {
    powershell(
      `
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $file = [IO.Compression.ZipFile]::OpenRead($env:OKH_ARCHIVE)
      try {
        foreach ($item in @('node.exe', 'LICENSE')) {
          $entry = $file.GetEntry("$env:OKH_NODE/$item")
          [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $env:OKH_DEST $item))
        }
      } finally { $file.Dispose() }
    `,
      { OKH_ARCHIVE: archive, OKH_NODE: id, OKH_DEST: dest },
    )
  } else {
    run('unzip', ['-qj', archive, id + '/node.exe', id + '/LICENSE', '-d', dest])
  }
}

function icon() {
  const png = join(stage, 'icon.png')
  if (win) {
    powershell(
      `
      Add-Type -AssemblyName System.Drawing
      $image = [Drawing.Image]::FromFile((Resolve-Path 'mac/Icon.png').Path)
      $scaled = [Drawing.Bitmap]::new($image, 256, 256)
      try { $scaled.Save($env:OKH_ICON, [Drawing.Imaging.ImageFormat]::Png) }
      finally { $scaled.Dispose(); $image.Dispose() }
    `,
      { OKH_ICON: png },
    )
  } else if (process.platform === 'darwin') {
    run('sips', ['-z', '256', '256', 'mac/Icon.png', '--out', png])
  } else {
    run('magick', ['mac/Icon.png', '-resize', '256x256', png])
  }
  const image = readFileSync(png)
  const header = Buffer.alloc(22)
  header.writeUInt16LE(1, 2) // ICO with one PNG, 0 / 0 encodes 256 × 256
  header.writeUInt16LE(1, 4)
  header.writeUInt16LE(1, 10)
  header.writeUInt16LE(32, 12)
  header.writeUInt32LE(image.length, 14)
  header.writeUInt32LE(header.length, 18)
  const file = join(stage, 'Icon.ico')
  writeFileSync(file, Buffer.concat([header, image]))
  return file
}

function desktop() {
  const dest = join(stage, 'desktop')
  run('dotnet', [
    'build',
    'windows/OKHarness.csproj',
    '--configuration',
    'Release',
    '--output',
    dest,
    '--nologo',
    '-p:Version=' + version,
    '-p:HarnessIcon=' + icon(),
  ])
  for (const name of [
    'OK Harness.exe',
    'OK Harness.exe.config',
    'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll',
    'WebView2-LICENSE.txt',
  ])
    copy(join(dest, name), name)
  const loader = join('runtimes', 'win-' + arch, 'native')
  mkdirSync(join(app, loader), { recursive: true })
  copy(join(dest, loader, 'WebView2Loader.dll'), join(loader, 'WebView2Loader.dll'))
}

function licenses() {
  copy('LICENSE', 'LICENSE')
  let notices = ''
  for (const name of ['agent-icons', 'grok-bot-mcp', 'agy-powertools'])
    notices += name + '\n' + readFileSync(join('vendor', name, 'LICENSE'), 'utf8') + '\n\n'
  for (const [dir, meta] of Object.entries(JSON.parse(readFileSync('package-lock.json')).packages)) {
    if (!dir || meta.dev || meta.optional || !existsSync(dir)) continue
    const license = readdirSync(dir).find((file) => /^licen[cs]e([.-](md|txt|mit|apache))?$/i.test(file))
    notices += dir.slice(13) + ' ' + meta.version + ' · ' + meta.license + '\n'
    if (license) notices += readFileSync(join(dir, license), 'utf8')
    notices += '\n\n'
  }
  writeFileSync(join(app, 'THIRD-PARTY-NOTICES.txt'), notices)
}

async function service() {
  mkdirSync(join(app, 'dist', 'assets'), { recursive: true })
  copy('dist/index.html', 'dist/index.html')
  const assets = Array.from(
    readFileSync('dist/index.html', 'utf8').matchAll(/"(\/assets\/[a-zA-Z0-9_-]+\.(?:js|css))"/g),
    (m) => m[1],
  )
  if (!assets.some((p) => p.endsWith('.js'))) throw Error('Build UI assets first')
  for (const asset of assets) copy('dist' + asset, 'dist' + asset)
  for (const file of ['icon.png', 'manifest.webmanifest', 'sw.js']) {
    mkdirSync(join(app, 'dist', 'phone'), { recursive: true })
    copy('dist/phone/' + file, 'dist/phone/' + file)
  }
  const entry = join(app, 'server', 'main.mjs')
  await build({
    entryPoints: ['server/main.mjs'],
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    outfile: entry,
    banner: { js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);' },
  })
  run(process.execPath, ['--check', entry])
}

try {
  mkdirSync(app)
  await service()
  licenses()
  desktop()
  await runtime()
  if (win && arch === process.arch) run(join(app, 'OK Harness.exe'), ['--check'])
  if (options.check) {
    console.log('Windows package staged and checked for ' + arch)
  } else {
    const file = join(stage, zip)
    if (win) {
      powershell(
        `
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::CreateFromDirectory($env:OKH_APP, $env:OKH_ZIP, [IO.Compression.CompressionLevel]::Optimal, $true)
      `,
        { OKH_APP: app, OKH_ZIP: file },
      )
    } else {
      execFileSync('zip', ['-qXr', file, 'OK Harness'], {
        cwd: stage,
        env: { ...process.env, COPYFILE_DISABLE: '1' },
      })
    }
    writeFileSync(file + '.sha256', sha(file) + '  ' + zip + '\n')
    renameSync(file, join(out, zip))
    renameSync(file + '.sha256', join(out, zip + '.sha256'))
    console.log('build/' + zip)
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}
