// Only launched by Antigravity after the user enables the sidecar. No TCP,
// shell, window control, background transcript scanning or default install.
import { execFile } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createConnection, createServer } from 'node:net'
import { mkdir, lstat, readFile, writeFile, readdir, rmdir, unlink, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify, isDeepStrictEqual } from 'node:util'
import { check, hash, home, uid } from './store.mjs'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const flag = '--antigravity-sidecar'
const offline = 'Sidecar 未连接，请在设置中准备配置并在 Antigravity 启用 OK Harness'
const unknown = '无法确认发送结果，请先核对 Antigravity 原会话，未自动重发'
const conflict = '已有同名文件或配置不匹配，请在本机检查'
const stat = (file) => lstat(file).catch((err) => {
  if (err.code !== 'ENOENT') throw err
})
function descriptor(command, main, profile) {
  return {
    command, args: [main, flag, profile], display_name: 'OK Harness',
    description: '从 OK Harness 向选定的桌面原会话发送文字。无需辅助功能。',
    restart_policy: 'never',
  }
}
function validate(id, text) {
  check(typeof id === 'string' && uuid.test(id) && typeof text === 'string' && text.trim() &&
    text.isWellFormed() && !text.includes('\0') && Buffer.byteLength(text) <= 120000, 'Sidecar 消息无效或过长')
  check(!text.startsWith('-'), 'Sidecar 正文不能以短横线开头，请先添加说明文字')
}
const receipt = ({ token, id, text }) => 'sidecar:' + hash(JSON.stringify([token, id, text]))

// A single bounded frame per connection. No reconnection after dispatch.
function request(path, data) {
  return new Promise((resolve) => {
    const stream = createConnection(path)
    const done = (v) => { stream.destroy(); resolve(v) }
    let result = ''
    stream.setTimeout(data ? 24000 : 900)
    stream.on('connect', () => stream.write(JSON.stringify(data) + '\n'))
    stream.on('data', (chunk) => {
      result += chunk
      if (result.length > 30) done('')
    })
    stream.on('end', () => done(result))
    stream.on('error', () => done(''))
    stream.on('timeout', () => done(''))
    stream.on('close', () => resolve(''))
  })
}

export function agySidecar({
  root = homedir(), profile = resolve(home), main = join(dirname(fileURLToPath(import.meta.url)), 'main.mjs'),
  run = promisify(execFile),
} = {}) {
  const parent = join(root, '.gemini', 'config', 'sidecars')
  const dir = join(parent, 'ok-harness')
  const file = join(dir, 'sidecar.json')
  const socket = join(dir, 'agent.sock')
  const config = descriptor(process.execPath, main, profile)
  const empty = { installed: false, ready: false, conflict: false, stale: false }
  const invalid = { ...empty, conflict: true }
  async function status() {
    for (const path of [dirname(dirname(parent)), dirname(parent), parent]) {
      const entry = await stat(path)
      if (!entry) return empty
      if (!entry.isDirectory() || entry.uid !== process.getuid() || (entry.mode & 0o022)) return invalid
    }
    const folder = await stat(dir)
    if (!folder) return empty
    if (!folder.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077)) return invalid
    const names = await readdir(dir)
    if (names.some((name) => !['sidecar.json', 'agent.sock'].includes(name))) return invalid
    const info = await stat(file)
    if (!info?.isFile() || info.size > 8192 || info.uid !== process.getuid()) return invalid
    const old = await readFile(file, 'utf8').then(JSON.parse).catch(() => null)
    if (!old || ![old.command, old.args?.[0], old.args?.[2]].every((v) => typeof v === 'string' && v.startsWith('/')) ||
      !isDeepStrictEqual(old, descriptor(old.command, old.args[0], old.args[2]))) return invalid
    const ipc = await stat(socket)
    if (ipc && (!ipc.isSocket() || ipc.uid !== process.getuid())) return invalid
    const reply = ipc ? await request(socket, null) : ''
    return { ...empty, installed: true, ready: reply === 'ready', stale: !isDeepStrictEqual(old, config) }
  }
  async function manage(action) {
    check(['status', 'prepare', 'remove'].includes(action))
    const state = await status()
    if (action === 'status') return state
    check(!state.conflict, conflict, 409)
    check(Buffer.byteLength(socket) < 104, '用户目录路径过长，无法创建 Sidecar 连接')
    check(!state.ready, '请先在 Antigravity 的自动化中暂停 OK Harness', 409)
    if (action === 'remove') {
      if (state.installed) {
        await unlink(file)
        if ((await stat(socket))?.isSocket()) await unlink(socket)
        await rmdir(dir)
      }
      return empty
    }
    if (!state.installed || state.stale) {
      await mkdir(parent, { mode: 0o700, recursive: true })
      if (!state.installed) await mkdir(dir, { mode: 0o700 })
      const tmp = join(dir, uid() + '.tmp')
      await writeFile(tmp, JSON.stringify(config, null, 2), { flag: 'wx', mode: 0o600 })
      await rename(tmp, file)
    }
    return status()
  }
  async function send(s, id, text) {
    validate(id, text)
    const state = await status()
    check(state.ready && !state.stale && resolve(s.folder) === profile, offline, 409)
    // A peer connecting to the socket cannot authorize sends. The originating
    // service commits a short-lived, single-use digest of the exact request.
    const data = { token: uid(), id, text }
    const key = receipt(data)
    s.set(key, Date.now() + 10000)
    try {
      check(await request(socket, data) === 'sent', unknown, 409)
    } finally {
      s.db.prepare('DELETE FROM records WHERE k=?').run(key)
    }
  }
  async function deliver(data) {
    const { token, id, text } = data
    validate(id, text)
    check(typeof token === 'string' && uuid.test(token))
    const db = new DatabaseSync(join(profile, 'data.sqlite'), { timeout: 1000 })
    try {
      const row = db.prepare('DELETE FROM records WHERE k=? RETURNING v').get(receipt(data))
      check(Number(row?.v) > Date.now())
    } finally {
      db.close()
    }
    // Official agentapi takes a positional prompt. Never forward output, argv
    // or process errors to either the browser or the client's sidecar log.
    const { stdout } = await run(join(root, '.gemini', 'antigravity', 'bin', 'agentapi'),
      ['send-message', '--as-user', id, text], { timeout: 18000, maxBuffer: 512000, killSignal: 'SIGKILL' })
    const ack = JSON.parse(stdout).response?.sendMessage
    check(ack?.recipientId === id && ack.content === text)
    return 'sent'
  }
  async function listen() {
    const state = await status()
    check(state.installed && !state.ready && !state.stale, offline)
    if ((await stat(socket))?.isSocket()) await unlink(socket)
    const server = createServer((stream) => {
      let input = ''
      stream.on('error', () => {})
      stream.setTimeout(22000, () => stream.destroy())
      stream.setEncoding('utf8')
      stream.on('data', function read(chunk) {
        input += chunk
        if (input.length > 250000) return stream.destroy()
        if (!input.includes('\n')) return
        stream.off('data', read)
        stream.pause()
        if (input === 'null\n') return stream.end('ready')
        Promise.resolve().then(() => deliver(JSON.parse(input))).then(
          (answer) => stream.end(answer), () => stream.end('failed'),
        )
      })
    })
    server.maxConnections = 8
    return new Promise((ok, fail) => {
      server.once('error', fail)
      server.listen(socket, () => ok(server))
    })
  }
  return { manage, send, listen }
}

export const sidecar = agySidecar()
