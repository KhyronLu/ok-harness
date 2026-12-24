import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
import { database, secret, uid } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { proof } from '../server/web.mjs'
import { failures } from '../server/failures.mjs'
import { backoff, newer, probe, recent, replaces } from '../server/service.mjs'

const agents = [{ id: 'codex', name: 'Codex', model: 'm', models: [{ id: 'm' }] }]
async function until(ready, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(40)) {
    const value = await ready()
    if (value) return value
  }
  assert.fail('timeout')
}
function chats(t, ask) {
  const root = mkdtempSync(join(tmpdir(), 'okh-service-'))
  const s = database(root)
  const e = engine(s, () => ({ agents, projects: [] }), ask)
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const limit = (full) => {
    const { page_count: n } = s.db.prepare('PRAGMA page_count').get()
    s.db.exec('PRAGMA max_page_count=' + (full ? n : 1000000))
  }
  return { s, e, limit, start: (body) => e.action('create', { kind: 'chat', members: ['codex'], topic: 't', body }).id }
}

test('only an outdated service is replaced, never a newer one from another place', () => {
  const self = { version: '0.8.2', build: 'a', place: 'x' }
  assert.equal(replaces(self, {}), true)
  assert.equal(replaces(self, { ...self }), false)
  assert.equal(replaces(self, { ...self, build: 'b' }), true)
  assert.equal(replaces(self, { ...self, build: 'b', place: 'y' }), false)
  assert.equal(replaces(self, { version: '0.8.1', build: 'b', place: 'y' }), true)
  assert.equal(replaces(self, { version: '0.9.0', build: 'b', place: 'y' }), false)
  assert(newer('0.10.0', '0.9.9') && !newer('0.8.2', '0.8.2') && !newer(undefined, '0.1.0'))
  assert.deepEqual([0, 1, 2].map(backoff), [1000, 2000, 4000])
  assert.deepEqual(recent([1, 5e6, 5e6 + 9e5], 5e6 + 5e5), [5e6])
})

test('a port held by another program is not mistaken for the service', async (t) => {
  const other = createServer((_, res) => res.end('{"proof":"guess"}'))
  await new Promise((ok) => other.listen(0, '127.0.0.1', ok))
  t.after(() => other.close())
  const { port } = other.address()
  assert.equal((await probe('http://127.0.0.1:' + port, 'c', 'real')).state, 'taken')
  await new Promise((ok) => other.close(ok))
  assert.equal((await probe('http://127.0.0.1:' + port, 'c', 'real')).state, 'free')
})

test('a full disk holds back one answer, which is saved once there is room again', async (t) => {
  let release
  const f = chats(t, async (_id, prompt) => {
    if (prompt.includes('big')) await new Promise((ok) => (release = ok))
    return prompt.includes('big') ? 'x'.repeat(50000) : 'small'
  })
  const id = f.start('big')
  await until(() => release)
  f.limit(true)
  release()
  await until(() => f.e.trouble.get(id))
  assert.match(f.e.trouble.get(id), /回复已经收到/)
  f.limit(false)
  await until(() => !f.e.running.has(id))
  assert.equal(f.s.read(id, 0, 9).at(-1).body.length, 50000)
  assert.equal(f.e.trouble.get(id), undefined)
  const next = f.start('small one')
  await until(() => f.s.read(next, 0, 9).length === 2)
})

test('an unexpected error pauses its own conversation and is recorded', async (t) => {
  const f = chats(t, async () => 'fine')
  const { post } = f.s
  f.s.post = (r, author, ...rest) => {
    if (author === 'codex' && r.topic === 't' && f.broken === r.id) throw Error('unexpected')
    return post(r, author, ...rest)
  }
  const id = f.e.action('create', { kind: 'chat', members: ['codex'], topic: 't' }).id
  f.broken = id
  f.e.action('post', { id, body: 'one' })
  await until(() => f.s.room(id).state === 'paused')
  assert.match(f.s.room(id).error, /重试/)
  assert.equal(failures(f.s)[0].kind, 'crash')
  f.broken = null
  const other = f.start('two')
  await until(() => f.s.read(other, 0, 9).length === 2)
})

// The real service in its own process, with its own folder and ports.
const files = join(realpathSync(tmpdir()), 'okh-service-' + uid())
const copies = {}
test.before(async () => {
  for (const [name, version] of [['one', '0.0.1'], ['two', '0.0.2']]) {
    const dir = join(files, name)
    cpSync(resolve('dist'), join(dir, 'dist'), { recursive: true })
    await build({
      entryPoints: [resolve('server/main.mjs')],
      outfile: join(dir, 'server/main.mjs'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'error',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    })
    writeFileSync(join(dir, 'dist/index.html'), version)
    copies[name] = join(dir, 'server/main.mjs')
  }
})
test.after(() => rmSync(files, { recursive: true, force: true }))

function running(t) {
  const home = mkdtempSync(join(tmpdir(), 'okh-service-home-'))
  const port = 20000 + Math.floor(Math.random() * 30000)
  const env = {
    ...process.env, OKH_HOME: home, OKH_PORT: String(port), OKH_RELAY_PORT: String(port + 1), OKH_PHONE_PORT: String(port + 2),
    OKH_UPDATES: 'off', OKH_NOTIFY: 'off', OKH_NO_OPEN: '1', PATH: '/usr/bin:/bin', HOME: home,
  }
  const url = 'http://127.0.0.1:' + port
  const s = database(home)
  const health = async () => {
    const challenge = secret()
    return probe(url, challenge, proof(s, challenge))
  }
  const open = (file, ...args) =>
    new Promise((ok) => execFile(process.execPath, [file, ...args], { env }, (err, out) => ok({ code: err?.code || 0, out: out.trim() })))
  const pid = (at = port) =>
    new Promise((ok) => execFile('/usr/sbin/lsof', ['-tiTCP:' + at, '-sTCP:LISTEN'], (_, out) => ok(Number(out) || 0)))
  t.after(async () => {
    await open(copies.two, '--stop')
    await until(async () => (await health()).state === 'free').catch(() => {})
    await delay(300)
    s.db.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  return { home, port, env, url, s, health, open, pid }
}
const mac = { skip: process.platform !== 'darwin' && 'needs lsof' }

test('opening a new version replaces the idle old service, and opening the same one keeps it', mac, async (t) => {
  const f = running(t)
  assert.equal((await f.open(copies.one, '--desktop')).out.length, 43)
  const first = await f.pid()
  assert.equal((await f.open(copies.one, '--desktop')).code, 0)
  assert.equal(await f.pid(), first)
  // The app was replaced in place while its service kept running.
  writeFileSync(join(files, 'one/dist/index.html'), '0.0.1 rebuilt')
  assert.equal(await (await fetch(f.url)).text(), '0.0.1')
  assert.equal((await f.open(copies.one, '--desktop')).code, 0)
  assert.notEqual(await f.pid(), first)
  assert.equal(await (await fetch(f.url)).text(), '0.0.1 rebuilt')
})

test('a killed service comes back by itself and says so, but not forever', mac, async (t) => {
  const f = running(t)
  await f.open(copies.two, '--desktop')
  for (let n = 0; n < 3; n++) {
    const pid = await until(() => f.pid())
    // The relay must be up before it can take over.
    await until(() => fetch('http://127.0.0.1:' + (f.port + 1)).then(() => true, () => false))
    process.kill(pid, 'SIGKILL')
    await until(async () => { const now = await f.pid(); return now && now !== pid }, 12000)
    await until(async () => (await f.health()).state === 'ours')
  }
  assert.match(failures(f.s)[0].message, /已自动恢复/)
  const pid = await f.pid()
  const relay = await until(() => f.pid(f.port + 1))
  process.kill(pid, 'SIGKILL')
  // The relay is what would start it again. It gives up and ends instead.
  await until(() => { try { process.kill(relay, 0) } catch { return true } }, 3000)
  assert.equal(await f.pid(), 0)
  // The user can still open it again.
  assert.equal((await f.open(copies.two, '--desktop')).code, 0)
})

test('a taken port is reported quickly, with the program that holds it', mac, async (t) => {
  const f = running(t)
  const other = spawn(process.execPath, ['-e', `require('http').createServer((q,r)=>r.end('x')).listen(${f.port},'127.0.0.1')`])
  t.after(() => other.kill())
  await until(async () => (await f.health()).state === 'taken')
  const from = Date.now()
  const { code, out } = await f.open(copies.two, '--desktop')
  assert.equal(code, 1)
  assert.match(out, new RegExp('端口 ' + f.port + ' 正被「node」占用'))
  assert(Date.now() - from < 6000)
  other.kill()
})
