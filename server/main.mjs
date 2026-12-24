import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { windows, windowsPath } from './windows.mjs'
import { resolve, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { database, secret, hash, check } from './store.mjs'
import { web, ticket, proof } from './web.mjs'
import { migrate } from './migration.mjs'
import { startRelay } from './relay.mjs'
process.umask(0o077)
const args = process.argv.slice(2)
const file = fileURLToPath(import.meta.url)
const port = Number(process.env.OKH_PORT || 43127),
  url = 'http://127.0.0.1:' + port
const s = database()
async function ready() {
  const challenge = secret()
  try {
    const r = await fetch(url + '/health/' + challenge, {
      redirect: 'error',
      signal: AbortSignal.timeout(1000),
    })
    return r.ok && (await r.json()).proof === proof(s, challenge)
  } catch {
    return false
  }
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
  if (args.includes('--relay') || args.includes('--stdio')) return startRelay()
  if (args.includes('--stop')) {
    if (!(await ready())) {
      console.log('服务未运行')
      return
    }
    const token = secret()
    s.set('stop:' + hash(token), Date.now() + 5000)
    const response = await fetch(url + '/api/shutdown', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-OKH': '1' },
      body: JSON.stringify({ token }),
    })
    check(response.ok, '仍有请求在运行，稍后再试')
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
    if (!(await ready())) {
      spawn(process.execPath, [file, '--background'], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
        cwd: dirname(file),
        env: process.env,
      }).unref()
      for (let n = 0; n < 80 && !(await ready()); n++) await delay(150)
    }
    if (args.includes('--start')) return check(await ready(), '服务未启动', 502)
    return pair()
  }
  if (await ready()) {
    if (!args.includes('--background')) {
      console.log('OK Harness 已运行', url)
      if (!process.env.OKH_NO_OPEN && (windows || process.platform === 'darwin')) await pair(true)
    }
    return
  }
  await migrate(s)
  const app = web(s, resolve(dirname(file), '../dist'), {
    shutdown: stop,
  })
  await new Promise((resolve, reject) => app.server.once('error', reject).listen(port, '127.0.0.1', resolve))
  app.engine.recover()
  const child = spawn(process.execPath, [file, '--relay'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  child.on('message', (msg) => {
    if (msg === 'ready') app.setRelay(true)
  })
  child.on('exit', () => {
    app.setRelay(false)
    console.error('MCP 中转已停止，请检查本机中转端口')
  })
  // On Windows killing our own PID can terminate immediately, skipping
  // signal handlers. API shutdown and console interrupts share this cleanup.
  function stop() {
    child.kill()
    app.sessions?.close()
    app.server.close()
    process.exit()
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop)
  await app.refresh()
  if (!args.includes('--background')) {
    console.log('OK Harness', url, '· 配对请用 npm run pair')
    if ((windows || process.platform === 'darwin') && !process.env.OKH_NO_OPEN) await pair(true)
  }
}
main().catch((e) => {
  console.error(
    e.status ? e.message : e.code === 'EADDRINUSE' ? '端口已占用' : '启动失败，请检查服务、权限和端口',
  )
  process.exitCode = 1
})
