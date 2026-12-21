import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { windows, windowsPath, windowsCommand } from '../server/windows.mjs'
import { projectDiscovery } from '../server/discovery.mjs'
import { commandLabel } from '../server/activity.mjs'
import { database } from '../server/store.mjs'

test('Windows activity labels only show known commands and arguments', () => {
  assert.equal(
    commandLabel('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "git.exe status"'),
    'git status',
  )
  assert.equal(commandLabel('cmd.exe /d /s /c "npm.cmd test"'), 'npm test')
  assert.equal(commandLabel('powershell.exe -Command git diff --stat'), 'git diff --stat')
  assert.doesNotMatch(commandLabel('pwsh -Command "echo private"') || '', /private/)
  assert.equal(commandLabel('powershell.exe -EncodedCommand fake'), undefined)
})

test('Windows local paths allow spaces, Unicode, drive letters and long path prefixes, reject remote or ambiguous roots', () => {
  const normalized = 'C:\\Work & Review\\调试'
  for (const path of ['C:/Work & Review/调试/', '\\\\?\\' + normalized, normalized])
    assert.equal(windowsPath(path), normalized)
  for (const path of [
    'C:',
    'C:foo',
    '/workspace',
    '\\workspace',
    '\\\\server\\share',
    '//host/docs',
    '\\\\?\\UNC\\server\\share',
    '\\\\.\\pipe\\test',
    'C:\\tmp\\..\\secrets',
    'C:\\folder\\note.md:stream',
    'C:\\CON.txt',
    'C:\\Test.\\ok',
    'C:\\foo\\name ',
    'C:\\foo\\\n',
    undefined,
  ])
    assert.equal(windowsPath(path), '')
})

const mock = (files, shim = '') => ({
  env: {
    PATH: '.;workspace;C:\\user\\node_modules\\.bin;"C:\\CLI Tools";C:\\second',
    APPDATA: 'C:\\roaming',
  },
  home: 'C:\\home',
  node: 'C:\\OK Harness\\node.exe',
  file: (path) => files.includes(path),
  read: () => shim,
})

test('Windows prefers absolute native CLI paths and ignores local npm project shims', () => {
  const file = 'C:\\CLI Tools\\agy.exe'
  const opts = mock([
    file,
    'C:\\second\\agy.exe',
    'C:\\user\\node_modules\\.bin\\agy.exe',
    'C:\\home\\.local\\bin\\claude.exe',
  ])
  assert.deepEqual(windowsCommand('agy', opts), [file, []])
  assert.deepEqual(windowsCommand('claude', opts), ['C:\\home\\.local\\bin\\claude.exe', []])
  for (const name of ['unknown', 'agy.exe', 'git', 'cmd', '..\\agy'])
    assert.equal(windowsCommand(name, opts), undefined)
})

test('Windows npm shims resolve to Node and a concrete script, never a command interpreter', () => {
  const dir = 'C:\\roaming\\npm'
  const target = 'node_modules\\@openai\\codex\\bin\\codex.js'
  const files = [win32.join(dir, 'codex.cmd'), win32.join(dir, target)]
  for (const prefix of ['%dp0%\\', '%~dp0']) {
    const opts = mock(files, '@ECHO off\r\n"%_prog%" "' + prefix + target + '" %*\r\n')
    assert.deepEqual(windowsCommand('codex', opts), [opts.node, [files[1]]])
  }
  for (const cmd of [
    '@echo off',
    'cmd /c codex %*',
    '"%dp0%\\..\\fake.js" %*',
    '"%dp0%\\node_modules\\..\\fake.js" %*',
    '"%dp0%\\node_modules\\file.bat" %*',
  ]) {
    const opts = mock(files, cmd)
    opts.file = (p) => !p.endsWith('.exe')
    assert.equal(windowsCommand('codex', opts), undefined)
  }
})

function fixture(t) {
  // Expand Windows 8.3 temp paths like fs.promises.realpath in the project identity check.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'okh-win-')))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }))
  return dir
}

test(
  'Windows project imports merge case and separator variants only for the same folder',
  { skip: !windows },
  async (t) => {
    const dir = fixture(t)
    const folder = join(dir, 'Test Project')
    mkdirSync(folder)
    const s = database(join(dir, 'data'))
    try {
      const inv = { projects: [] }
      const discovery = projectDiscovery(
        s,
        () => inv,
        async () => ({
          rows: [
            { path: folder, source: 'codex', id: 'one' },
            { path: '\\\\?\\' + folder.toUpperCase(), source: 'codex', id: 'one' },
            { path: folder.toLowerCase().replaceAll('\\', '/'), source: 'antigravity', id: 'two' },
          ],
          unavailable: [],
        }),
        () => true,
      )
      const { projects } = await discovery.preview('session')
      assert.equal(projects.length, 1)
      assert.deepEqual(projects[0].counts, { codex: 1, antigravity: 1 })
      const applied = await discovery.apply('session', [projects[0].key], true)
      assert.equal(applied.added, 1)
      assert.equal(applied.history.length, 2)
      assert.equal((await discovery.preview('session')).projects[0].existing, true)
    } finally {
      s.db.close()
    }
  },
)

test(
  'Windows npm CLI login, model enumeration and direct chat preserve stdin and argument boundaries',
  { skip: !windows },
  async (t) => {
    const dir = fixture(t)
    const bin = join(dir, 'CLI & 中文')
    const js = join(bin, 'node_modules', '@openai', 'codex', 'bin')
    mkdirSync(js, { recursive: true })
    writeFileSync(
      join(bin, 'codex.cmd'),
      '@exit /b 42\r\n"%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.cjs" %*\r\n',
    )
    writeFileSync(
      join(js, 'codex.cjs'),
      [
        'const args = process.argv.slice(2)',
        "if (args.join(' ') === 'login status') process.exit(0)",
        "if (args[0] === 'app-server') {",
        "  require('node:readline').createInterface({input: process.stdin}).on('line', line => {",
        '    const { method, id } = JSON.parse(line)',
        "    if (id != null) console.log(JSON.stringify({ id, result: method === 'initialize' ? {} : {data:[{id:'offline-model'}]} }))",
        '  })',
        "} else if (args[0] === 'exec') {",
        "  let content = ''",
        "  process.stdin.setEncoding('utf8')",
        "  process.stdin.on('data', chunk => { content += chunk })",
        "  process.stdin.on('end', () => require('node:fs').writeFileSync(args[args.indexOf('-o')+1], args[args.indexOf('-m')+1] + '|' + content))",
        '} else process.exit(1)',
      ].join('\n'),
    )
    const source = [
      "import { answer } from './server/local.mjs'",
      "import { officialLogin } from './server/official-login.mjs'",
      "import { codexModels } from './server/codex-history.mjs'",
      "import { command } from './server/runtime.mjs'",
      "if (!command('codex', [])[1][0]?.endsWith('codex.cjs')) process.exit(2)",
      "const state = await officialLogin((id)=>id==='codex').list()",
      'const models = await codexModels()',
      "const text = await answer('codex', '中文问答 & echo %PATH%', 'test & %PATH% <model>', AbortSignal.timeout(10000))",
      'console.log(JSON.stringify([state.codex,models[0].id,text]))',
    ].join('\n')
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: bin,
        USERPROFILE: dir,
        APPDATA: dir,
        LOCALAPPDATA: dir,
        TEMP: dir,
        TMP: dir,
        OKH_HOME: join(dir, 'harness'),
      },
      windowsHide: true,
      timeout: 30000,
    })
    assert.deepEqual(JSON.parse(stdout), [
      'connected',
      'offline-model',
      'test & %PATH% <model>|中文问答 & echo %PATH%',
    ])
  },
)
