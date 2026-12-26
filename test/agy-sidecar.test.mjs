import test from 'node:test'
import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { agySidecar } from '../server/agy-sidecar.mjs'
import { database, hash, uid } from '../server/store.mjs'

const unix = { skip: process.platform === 'win32', timeout: 10000 }
const empty = { installed: false, ready: false, conflict: false, stale: false }
const prepared = { ...empty, installed: true }
const reply = (recipientId, content) => ({
  stdout: JSON.stringify({ response: { sendMessage: { recipientId, content } } }),
})

function setup(t, respond = reply) {
  // The normal macOS temp path can exceed the Unix socket limit.
  const root = mkdtempSync('/tmp/okh-agy-')
  chmodSync(root, 0o700)
  const profile = join(root, 'profile')
  const s = database(profile)
  const dir = join(root, '.gemini', 'config', 'sidecars', 'ok-harness')
  const file = join(dir, 'sidecar.json')
  const socket = join(dir, 'agent.sock')
  assert(Buffer.byteLength(socket) < 104)
  const calls = []
  const run = async (program, args) => {
    calls.push({ program, args })
    return respond(args[2], args[3])
  }
  const build = (version) => agySidecar({ root, profile, main: join(root, version, 'main.mjs'), run })
  const bridge = build('installed app')
  let server
  const stop = async () => {
    if (server?.listening) await new Promise((resolve) => server.close(resolve))
  }
  t.after(async () => {
    await stop()
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  async function start() {
    await bridge.manage('prepare')
    server = await bridge.listen()
  }
  return { root, profile, dir, file, socket, s, calls, build, bridge, start, stop }
}

test('configuration is opt-in and can be updated or removed only while stopped', unix, async (t) => {
  const { root, profile, dir, file, s, bridge, build, start, stop, calls } = setup(t)
  assert.deepEqual(await bridge.manage('status'), empty)
  assert(!existsSync(dir))
  await assert.rejects(bridge.listen(), /未连接/)
  await assert.rejects(bridge.send(s, uid(), '离线'), { status: 409 })
  assert.deepEqual(await bridge.manage('prepare'), prepared)
  assert.equal(lstatSync(dir).mode & 0o777, 0o700)
  assert.equal(lstatSync(file).mode & 0o777, 0o600)
  const config = () => JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(config().command, process.execPath)
  assert.deepEqual(config().args, [join(root, 'installed app', 'main.mjs'), '--antigravity-sidecar', profile])
  assert.equal(config().restart_policy, 'never')
  await assert.rejects(bridge.send(s, uid(), '未启用'), { status: 409 })
  await start()
  assert.deepEqual(await bridge.manage('status'), { ...prepared, ready: true })
  const moved = build('moved app')
  assert.deepEqual(await moved.manage('status'), { ...prepared, ready: true, stale: true })
  await assert.rejects(moved.send(s, uid(), '旧路径'), { status: 409 })
  await assert.rejects(moved.manage('prepare'), { status: 409 })
  await assert.rejects(bridge.manage('remove'), { status: 409 })
  assert.equal(config().args[0], join(root, 'installed app', 'main.mjs'))
  await stop()
  assert.deepEqual(await moved.manage('prepare'), prepared)
  assert.equal(config().args[0], join(root, 'moved app', 'main.mjs'))
  assert.deepEqual(await moved.manage('remove'), empty)
  assert(!existsSync(dir))
  assert.deepEqual(calls, [])
})

test('foreign files and symlinks are never overwritten or removed', unix, async (t) => {
  const { root, dir, file, socket, bridge } = setup(t)
  const blocked = async () => {
    assert.equal((await bridge.manage('status')).conflict, true)
    for (const action of ['prepare', 'remove']) await assert.rejects(bridge.manage(action), { status: 409 })
  }
  await bridge.manage('prepare')
  const original = readFileSync(file, 'utf8')
  const personal = join(dir, 'notes.txt')
  writeFileSync(personal, 'keep')
  await blocked()
  assert.equal(readFileSync(personal, 'utf8'), 'keep')
  unlinkSync(personal)
  writeFileSync(file, JSON.stringify({ ...JSON.parse(original), custom: true }))
  await blocked()
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).custom, true)
  const target = join(root, 'other.json')
  writeFileSync(target, original, { mode: 0o600 })
  unlinkSync(file)
  symlinkSync(target, file)
  await blocked()
  assert(lstatSync(file).isSymbolicLink())
  assert.equal(readFileSync(target, 'utf8'), original)
  unlinkSync(file)
  renameSync(target, file)
  symlinkSync(file, socket)
  await blocked()
  assert(lstatSync(socket).isSymbolicLink())
  unlinkSync(socket)
  const elsewhere = join(root, 'elsewhere')
  renameSync(dir, elsewhere)
  symlinkSync(elsewhere, dir)
  await blocked()
  assert(lstatSync(dir).isSymbolicLink())
  assert.equal(readFileSync(file, 'utf8'), original)
})

test('a linked ancestor cannot redirect installation or removal to another directory', unix, async (t) => {
  const { root, bridge, file } = setup(t)
  const elsewhere = join(root, 'elsewhere')
  let path = root
  for (const folder of ['.gemini', 'config', 'sidecars']) {
    path = join(path, folder)
    mkdirSync(elsewhere, { mode: 0o700 })
    symlinkSync(elsewhere, path)
    assert.equal((await bridge.manage('status')).conflict, true)
    await assert.rejects(bridge.manage('prepare'), { status: 409 })
    assert.deepEqual(readdirSync(elsewhere), [])
    unlinkSync(path)
    renameSync(elsewhere, path)
  }
  await bridge.manage('prepare')
  const original = readFileSync(file, 'utf8')
  renameSync(path, elsewhere)
  symlinkSync(elsewhere, path)
  await assert.rejects(bridge.manage('remove'), { status: 409 })
  assert.equal(readFileSync(file, 'utf8'), original)
})

test('only valid, profile-bound text goes to the App helper as a single argument', unix, async (t) => {
  const { root, s, bridge, start, calls } = setup(t)
  const id = uid()
  const text = '保留空格、换行和标点。\n' + '💬'.repeat(18000) + ' " $ &  '
  await start()
  const other = database(join(root, 'another profile'))
  try {
    await assert.rejects(bridge.send(other, id, text), { status: 409 })
  } finally {
    other.db.close()
  }
  await assert.rejects(bridge.send(s, 'unknown', text), { status: 400 })
  for (const value of ['', '  ', '-flag', 'a\0b', '\ud800', '字'.repeat(40001)])
    await assert.rejects(bridge.send(s, id, value), { status: 400 })
  await bridge.send(s, id, text)
  assert.deepEqual(calls, [{
    program: join(root, '.gemini', 'antigravity', 'bin', 'agentapi'),
    args: ['send-message', '--as-user', id, text],
  }])
  assert.deepEqual(s.list('sidecar:'), [])
})

test('wrong or missing acknowledgements never cause a retry or expose the prompt', unix, async (t) => {
  const cases = [
    (id, text) => reply(uid(), text),
    (id, text) => reply(id, text + '!'),
    () => ({ stdout: '{}' }),
    (id, text) => ({ stdout: text }),
    (id, text) => { throw Error('mock process error ' + text) },
  ]
  const { s, bridge, start, calls } = setup(t, (id, text) => cases[calls.length - 1](id, text))
  await start()
  for (let i = 0; i < cases.length; i++) {
    const text = '模拟消息 ' + i
    await assert.rejects(bridge.send(s, uid(), text), (err) =>
      err.status === 409 && err.message.includes('未自动重发') && !err.message.includes(text),
    )
    assert.equal(calls.length, i + 1)
    assert.deepEqual(s.list('sidecar:'), [])
  }
})

function frame(socket, data) {
  return new Promise((resolve, reject) => {
    const peer = createConnection(socket)
    let result = ''
    peer.setTimeout(3000, () => peer.destroy(Error('No reply')))
    peer.on('error', reject)
    peer.on('connect', () => peer.write(JSON.stringify(data) + '\n'))
    peer.on('data', (chunk) => { result += chunk })
    peer.on('end', () => resolve(result))
  })
}

test('socket requests need an unexpired, exact and single-use local authorization', unix, async (t) => {
  const { bridge, socket, s, calls, start } = setup(t)
  await start()
  const data = { token: uid(), id: uid(), text: '只发送一次' }
  const key = 'sidecar:' + hash(JSON.stringify([data.token, data.id, data.text]))
  assert.equal(await frame(socket, data), 'failed')
  s.set(key, Date.now() - 1000)
  assert.equal(await frame(socket, data), 'failed')
  s.set(key, Date.now() + 10000)
  for (const change of [{ token: uid() }, { id: uid() }, { text: '其他文字' }])
    assert.equal(await frame(socket, { ...data, ...change }), 'failed')
  assert.equal(calls.length, 0)
  const outcomes = await Promise.all([frame(socket, data), frame(socket, data)])
  assert.deepEqual(outcomes.sort(), ['failed', 'sent'])
  assert.equal(s.get(key), null)
  assert.equal(await frame(socket, data), 'failed')
  assert.equal(calls.length, 1)
  assert.equal((await bridge.manage('status')).ready, true)
})
