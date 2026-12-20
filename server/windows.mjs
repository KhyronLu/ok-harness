// Win32-specific operations stay out of the browser and never use cmd.exe.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { win32 as path } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export const windows = process.platform === 'win32'

// Codex can return \\?\C:\... and the desktop apps can return file:///C:/...
// Only the local drive form is accepted. Do not contact UNC servers or use
// drive-relative paths, alternate data streams or Windows device namespaces.
export function windowsPath(value) {
  if (typeof value !== 'string') return ''
  const name = value.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '').replaceAll('/', '\\')
  if (!/^[a-z]:\\/i.test(name) || /[:<>"|?*\x00-\x1f]/.test(name.slice(2))) return ''
  if (
    name
      .slice(3)
      .split('\\')
      .some((part) => /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
  )
    return ''
  const normalized = path.normalize(name)
  return normalized.length > 3 ? normalized.replace(/\\$/, '') : normalized
}
export const localPath = (value) => (windows ? windowsPath(value) : value)
export const pathKey = (value) => (windows ? windowsPath(value).toLowerCase() : value)
export const samePath = (a, b) => (windows ? !!pathKey(a) && pathKey(a) === pathKey(b) : a === b)

const isFile = (file) => {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}
function readShim(file) {
  try {
    if (statSync(file).size <= 16384) return readFileSync(file, 'utf8')
  } catch {}
  return ''
}

// npm creates .cmd wrappers. Resolve only their local node_modules entry,
// pass arguments directly to Node and never execute the wrapper's shell text.
export function windowsCommand(
  name,
  { env = process.env, home = homedir(), node = process.execPath, file = isFile, read = readShim } = {},
) {
  if (!/^(?:codex|dsh|agy|orca|git|basic-memory|claude|pdftotext)$/.test(name)) return
  const local = windowsPath(env.LOCALAPPDATA)
  const roaming = windowsPath(env.APPDATA)
  const folders = [
    ...(env.PATH || '').split(';').map((dir) => dir.trim().replace(/^"([^"]+)"$/, '$1')),
    path.join(home, '.local', 'bin'),
    ...(roaming ? [path.join(roaming, 'npm')] : []),
    ...(name === 'git' && local ? [path.join(local, 'Programs', 'Git', 'cmd')] : []),
    ...(name === 'git' && env.ProgramFiles ? [path.join(env.ProgramFiles, 'Git', 'cmd')] : []),
  ]
  for (const dir of new Set(folders.map(windowsPath).filter(Boolean))) {
    if (/\\node_modules\\\.bin$/i.test(dir)) continue
    const exe = path.join(dir, name + '.exe')
    if (file(exe)) return [exe, []]
    if (['git', 'basic-memory', 'claude', 'pdftotext'].includes(name)) continue
    const shim = path.join(dir, name + '.cmd')
    if (!file(shim)) continue
    const match = read(shim).match(/"%(?:dp0%\\|~dp0)(node_modules\\[\w@.\\ -]+\.(?:c?js|mjs|exe))"\s+%\*/i)
    if (!match || match[1].split('\\').some((x) => !x || /[ .]$/.test(x))) continue
    const target = path.join(dir, match[1])
    if (file(target)) return /\.exe$/i.test(target) ? [target, []] : [node, [target]]
  }
}

const exec = promisify(execFile)
function powershell(script, env, timeout = 90000) {
  const root = windowsPath(process.env.SystemRoot)
  if (!root) throw Error('Windows 系统目录不可用')
  return exec(
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script],
    { env, windowsHide: true, timeout, maxBuffer: 16384 },
  )
}
export async function windowsFolder(env) {
  const { stdout } = await powershell(
    [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.ShowNewFolderButton = $false',
      'try { if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.SelectedPath) } } finally { $dialog.Dispose() }',
    ].join('\n'),
    env,
  )
  return { path: windowsPath(stdout.trim()) }
}
export async function windowsClaude(env) {
  const cli = windowsCommand('claude')
  if (!cli) return
  const [exe] = cli
  try {
    // The official Windows release is signed by Anthropic, PBC. Accept
    // neither unsigned wrappers nor a certificate with a similar subject.
    await powershell(
      [
        "$ErrorActionPreference = 'Stop'",
        '$s = Get-AuthenticodeSignature -LiteralPath $env:OKH_CLAUDE_EXE',
        "if ($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Anthropic, PBC') { exit 1 }",
      ].join('\n'),
      { ...env, OKH_CLAUDE_EXE: exe },
      8500,
    )
    return exe
  } catch {
    return
  }
}
