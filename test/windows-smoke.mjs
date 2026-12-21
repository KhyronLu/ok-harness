import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

// Exercise the actual extracted app, away from the source tree, with no
// inherited credentials, user files, Agent CLIs or fixed service ports.
const execute = promisify(execFile)
const host = '127.0.0.1'
async function reserve(port = 0) {
  const server = createServer()
  await new Promise((ok, fail) => server.once('error', fail).listen(port, host, ok))
  return server
}

async function released(port) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const s = await reserve(port)
      s.close()
      return
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
      await delay(100)
    }
  }
  throw Error('A service is still listening after --stop.')
}

export async function verifySession(url, code, first, project) {
  const request = (path, init) =>
    fetch(url + path, { redirect: 'error', signal: AbortSignal.timeout(10000), ...init })
  const post = (op, params = {}, cookie = '') =>
    request('/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OKH': '1', origin: url, cookie },
      body: JSON.stringify(params),
    })
  const health = await request('/health/' + randomBytes(32).toString('base64url'))
  assert.equal(health.status, 200)
  assert(/^[a-f0-9]{64}$/.test((await health.json()).proof))
  const index = await request('/')
  assert.equal(index.status, 200)
  const assets = [...(await index.text()).matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)]
  assert(assets.some(([, path]) => path.endsWith('.js')))
  assert(assets.some(([, path]) => path.endsWith('.css')))
  for (const [, path] of assets) {
    const res = await request(path)
    assert.equal(res.status, 200)
    assert((await res.arrayBuffer()).byteLength > 0)
  }
  assert.equal((await post('state')).status, 401)
  assert(/^[\w-]{43}$/.test(code), 'Missing pairing code')
  const pair = await post('pair', { token: code })
  assert.equal(pair.status, 200)
  const header = pair.headers.get('set-cookie')
  assert(header?.startsWith('okh=') && header.includes('HttpOnly') && header.includes('SameSite=Strict'))
  const cookie = header.split(';')[0]
  assert.equal((await post('pair', { token: code })).status, 401)
  async function api(op, body) {
    const reply = await post(op, body, cookie)
    assert.equal(reply.status, 200, op + ' failed')
    return reply.json()
  }
  let state = await api('state')
  for (let n = 0; n < 100 && (state.loading || !state.relayOnline); n++) {
    await delay(100)
    state = await api('state')
  }
  assert(state.local && !state.loading && state.relayOnline)
  assert.equal(state.rooms.length, 0)
  assert.equal(state.projects.length, first ? 0 : 1)
  assert.equal(state.gemini, false)
  assert.equal(state.suggestProjectSync, first)
  if (process.platform === 'win32') {
    assert.equal(state.windows, true)
    for (const op of ['phone', 'desktop', 'gemini'])
      assert.equal((await post(op, { action: 'inspect' }, cookie)).status, 403)
    assert.equal(state.loginState.codex, 'missing')
    assert.equal(state.loginState.antigravity, 'missing')
  }
  if (first) await api('projectSync', { action: 'skip' })
  assert.equal((await api('state')).suggestProjectSync, false)
  assert.equal((await api('projectSync', { action: 'preview' })).projects.length, 0)
  const row = await api('projectAdd', { mode: 'import', path: project, localOnly: true })
  assert(row.localOnly && row.name === basename(project))
  assert.equal((await api('state')).projects.length, 1)
}

async function smoke(root, temp) {
  const exe = join(root, 'OK Harness.exe')
  const node = join(root, 'runtime', 'node.exe')
  const server = join(root, 'server', 'main.mjs')
  for (const file of [
    exe,
    node,
    server,
    join(root, 'dist', 'index.html'),
    join(root, 'Microsoft.Web.WebView2.Core.dll'),
    join(root, 'Microsoft.Web.WebView2.WinForms.dll'),
    join(root, 'runtimes', 'win-' + process.arch, 'native', 'WebView2Loader.dll'),
  ])
    assert((await stat(file)).isFile())
  const files = await readdir(root, { recursive: true })
  assert(
    !files.some((f) =>
      /(?:^|[\\/])(?:\.env|auth\.json|\.git|\.codex|\.claude|\.gemini)(?:[.\\/]|$)|\.(?:sqlite.*|db|pem|p12|pfx|key|log|jsonl)$/i.test(
        f,
      ),
    ),
    'Unexpected state or private file in portable archive',
  )
  const ui = await reserve()
  const relay = await reserve()
  const port = ui.address().port
  const relayPort = relay.address().port
  ui.close()
  relay.close()
  const env = {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    ComSpec: process.env.ComSpec,
    PATH: join(process.env.SystemRoot, 'System32'),
    HOME: temp,
    USERPROFILE: temp,
    TEMP: temp,
    TMP: temp,
    LOCALAPPDATA: join(temp, 'Local'),
    APPDATA: join(temp, 'Roaming'),
    OKH_HOME: join(temp, '应用 数据'),
    OKH_NO_OPEN: '1',
    OKH_ORCA: 'off',
    OKH_PORT: String(port),
    OKH_RELAY_PORT: String(relayPort),
  }
  const project = join(temp, '示例 Project')
  for (const dir of [env.APPDATA, env.LOCALAPPDATA, project]) await mkdir(dir)
  const run = async (program, args) => {
    try {
      const { stdout } = await execute(program, args, { env, cwd: temp, timeout: 40000, windowsHide: true })
      return stdout.trim()
    } catch (error) {
      // Never include stdout, stderr, the pairing code, or cookies in CI logs.
      throw Error('Failed to run ' + args.at(-1) + ' (exit ' + error.code + ')')
    }
  }
  await run(exe, ['--check'])
  // Exercise the actual packaged pipe and JSON decoder, without contacting
  // any real client on this computer or making a network request.
  const invalid = execute(exe, ['--window-control'], { env, cwd: temp, timeout: 10000, windowsHide: true })
  invalid.child.stdin.end(JSON.stringify({ command: 'send', agent: 'unsupported', text: '拒绝' }))
  assert.equal((await invalid).stdout.trim(), 'identity')
  assert.equal(await run(node, ['-p', 'process.arch']), process.arch)
  for (const first of [true, false]) {
    try {
      const ticket = await run(node, [server, '--desktop'])
      await verifySession('http://' + host + ':' + port, ticket, first, project)
      assert((await stat(join(env.OKH_HOME, 'data.sqlite'))).isFile())
    } finally {
      await run(exe, ['--stop'])
      await Promise.all([released(port), released(relayPort)])
    }
  }
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  assert(process.platform === 'win32' && process.argv[2], 'Expected the extracted Windows app directory.')
  const temp = await mkdtemp(join(tmpdir(), 'OK Harness 测试-'))
  try {
    await smoke(resolve(process.argv[2]), temp)
    console.log('Windows packaging, service health, pairing, project sync, restart and shutdown passed.')
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5 })
  }
}
