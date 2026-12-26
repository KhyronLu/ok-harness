import { agySidecar } from './agy-sidecar.mjs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { windows, windowsPath } from './windows.mjs'
import { resolve, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { database, secret, hash, check } from './store.mjs'
import { web, ticket, proof } from './web.mjs'
import { migrate } from './migration.mjs'
import { startRelay } from './relay.mjs'
import { background, backoff, buildOf, holder, most, probe, recent, replaces, restarts } from './service.mjs'
import { noteCrash, noteRestart } from './failures.mjs'
import pkg from '../package.json' with { type: 'json' }
process.umask(0o077)
const args = process.argv.slice(2)
const file = fileURLToPath(import.meta.url)
const port = Number(process.env.OKH_PORT || 43127),
  url = 'http://127.0.0.1:' + port
if (args[0] === '--antigravity-sidecar') {
  try {
    check(process.platform === 'darwin' && args.length === 2 && args[1] === resolve(args[1]))
    await agySidecar({ profile: args[1] }).listen()
    await new Promise(() => {})
  } catch {
    process.exit(1)
  }
}
const s = database()
const dist = resolve(dirname(file), '../dist')
const identity = () => ({ version: pkg.version, build: buildOf(file, dist, pkg.version), place: proof(s, file) })
async function look() {
  const challenge = secret()
  return probe(url, challenge, proof(s, challenge))
}
const ready = async () => (await look()).state === 'ours'
// False when the running service still has work to finish.
async function halt() {
  const token = secret()
  s.set('stop:' + hash(token), Date.now() + 5000)
  const response = await fetch(url + '/api/shutdown', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-OKH': '1' },
    body: JSON.stringify({ token }),
  })
  return response.ok
}
// Leave a current service running, replace an outdated idle one, start one if
// there is none, and say what is in the way otherwise.
async function ensure() {
  let now = await look()
  for (let n = 0; n < 4 && ['taken', 'silent'].includes(now.state); n++) {
    await delay(300)
    now = await look()
  }
  const self = identity()
  if (now.state === 'ours' && replaces(self, now)) {
    if (await halt().catch(() => false))
      for (let n = 0; n < 40 && now.state !== 'free'; n++) {
        await delay(100)
        now = await look()
      }
    else s.set('service-update', { version: self.version, build: self.build })
  }
  if (now.state === 'free') {
    let left = 80
    background(file).once('exit', () => (left = Math.min(left, 14)))
    while (left-- > 0 && now.state !== 'ours') {
      await delay(150)
      now = await look()
    }
  }
  if (now.state === 'ours') return
  if (now.state === 'free') check(false, '后台服务没能启动，请重试；反复出现时请重新安装 OK Harness', 502)
  const name = await holder(port)
  check(false, '端口 ' + port + ' 正被' + (name ? '「' + name + '」' : '其他程序') + '占用。请先退出它，再重试', 502)
}
async function pair(browser = false) {
  if (!(await ready())) throw new Error('受信服务未启动，或端口被占用')
  const token = ticket(s)
  if (browser) {
    const opener = windows ? join(windowsPath(process.env.SystemRoot), 'explorer.exe') : '/usr/bin/open'
    if (windows && !windowsPath(opener)) throw Error('Windows 系统目录不可用')
    const browser = spawn(opener, [url + '/#' + token], { stdio: 'ignore', detached: true, windowsHide: true })
    browser.on('error', () => console.error('请在本机浏览器中打开 ' + url + ' 并用 npm run pair 配对'))
    browser.unref()
    return
  }
  if (args.includes('--desktop') || process.stdout.isTTY) console.log(token)
  else throw new Error('请在本机交互式终端运行配对')
}
async function main() {
  if (args.includes('--relay') || args.includes('--stdio')) return startRelay(file)
  if (args.includes('--stop')) {
    if (!(await ready())) {
      console.log('服务未运行')
      return
    }
    check(await halt(), '仍有请求在运行，稍后再试')
    console.log('本机服务已停止')
    return
  }
  if (args.includes('--revoke')) {
    s.db.exec("DELETE FROM records WHERE k GLOB 'auth:*' OR k GLOB 'pair:*' OR k GLOB 'phone:*'")
    return
  }
  if (args.includes('--access')) {
    const id = args[args.indexOf('--access') + 1]
    check(['grok', 'claude'].includes(id))
    if (args.includes('--off')) {
      s.set('access:' + id, null)
      if (id === 'grok') s.set('webhook', null)
      return
    }
    check(process.stdout.isTTY, '令牌只能在交互式终端生成')
    if (id === 'grok') {
      const url = process.env.OKH_WEBHOOK_URL,
        key = process.env.OKH_WEBHOOK_KEY
      check(
        url && key && /^https:\/\//.test(url) && !new URL(url).username && !new URL(url).password,
        '需要 HTTPS routine URL 与密钥',
      )
      s.set('webhook', { url, key })
    }
    const token = secret()
    s.set('access:' + id, hash(token))
    console.log('请保存到连接器，仅显示一次：', token)
    return
  }
  if (args.includes('--pair')) return pair()
  // --start is the login item: the same background service, no pairing token.
  if (args.includes('--desktop') || args.includes('--start')) {
    await ensure()
    if (args.includes('--start')) return
    return pair()
  }
  if (await ready()) {
    if (!args.includes('--background')) {
      console.log('OK Harness 已运行', url)
      if (!process.env.OKH_NO_OPEN && (windows || process.platform === 'darwin')) await pair(true)
    }
    return
  }
  // One conversation's unexpected error is recorded, not fatal. Anything that
  // does end the process leaves its reason for the next start.
  process.on('unhandledRejection', (err) => noteCrash(s, err, false))
  process.on('uncaughtExceptionMonitor', (err) => noteCrash(s, err))
  await migrate(s)
  const app = web(s, dist, {
    shutdown: stop,
    identity: identity(),
  })
  await new Promise((resolve, reject) => app.server.once('error', reject).listen(port, '127.0.0.1', resolve))
  if (s.get('service-update')) s.set('service-update', null)
  if (restarts().length) noteRestart(s)
  app.engine.recover()
  let child,
    lost = []
  function relay() {
    // The relay also starts a crashed background service again.
    child = spawn(process.execPath, [file, '--relay', ...(args.includes('--background') ? ['--guard'] : [])], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    child.on('error', () => {})
    child.on('message', (msg) => {
      if (msg === 'ready') app.setRelay(true)
    })
    child.on('exit', () => {
      app.setRelay(false)
      lost = recent(lost)
      if (lost.length >= most) return console.error('MCP 中转已停止，请检查本机中转端口')
      setTimeout(relay, backoff(lost.length)).unref()
      lost.push(Date.now())
    })
  }
  relay()
  // On Windows killing our own PID can terminate immediately, skipping
  // signal handlers. API shutdown and console interrupts share this cleanup.
  function stop() {
    child.kill()
    app.sessions?.close()
    app.server.close()
    process.exit()
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop)
  for (let n = 0; ; n++)
    try {
      await app.refresh()
      break
    } catch (err) {
      noteCrash(s, err, false)
      await delay(Math.min(backoff(n), 60000))
    }
  if (!args.includes('--background')) {
    console.log('OK Harness', url, '· 配对请用 npm run pair')
    if ((windows || process.platform === 'darwin') && !process.env.OKH_NO_OPEN) await pair(true)
  }
}
main().catch((e) => {
  const message = e.status ? e.message : e.code === 'EADDRINUSE' ? '端口已占用' : '启动失败，请检查服务、权限和端口'
  console.error(message)
  // The app window shows this line instead of a pairing token.
  if (args.includes('--desktop')) console.log(message)
  process.exitCode = 1
})
