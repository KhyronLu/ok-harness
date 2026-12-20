import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { command, cleanEnv, installed } from './runtime.mjs'
import { check } from './store.mjs'

// The provider's own CLI handles browser OAuth, redirect and persistence.
// Only the exit code crosses this boundary. Never collect tokens or sign-in URLs.
function execute(id, args, timeout) {
  return new Promise((resolve) => {
    const child = spawn(...command(id, args), {
      windowsHide: true,
      env: cleanEnv(),
      cwd: homedir(),
      stdio: 'ignore',
      timeout,
    })
    child.once('error', () => resolve(null))
    child.once('close', (code) => resolve(code))
  })
}

const statusArgs = {
  codex: ['login', 'status'],
  antigravity: ['login', '--status'],
}
export function officialLogin(has = installed, run = execute) {
  async function status(id) {
    if (!has(id)) return 'missing'
    const code = await run(id, statusArgs[id], 4500).catch(() => null)
    return code === 0 ? 'connected' : code === 1 ? 'unconfirmed' : 'unknown'
  }
  async function list() {
    return Object.fromEntries(
      await Promise.all(Object.keys(statusArgs).map(async (id) => [id, await status(id)])),
    )
  }
  async function login(id, reauthorize = false) {
    check(typeof id === 'string' && Object.hasOwn(statusArgs, id), '请选择受支持的官方 CLI')
    check(has(id), '请先安装官方 CLI')
    check((await status(id)) !== 'connected' || reauthorize === true, '已检测到本机登录，请确认后重新授权。', 409)
    const result = await run(id, ['login'], 180000)
    check(
      result === 0 && (await status(id)) === 'connected',
      '未确认登录完成，请在官方 CLI 中登录后刷新。',
      409,
    )
  }
  return { list, login }
}
