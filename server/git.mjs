import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { bin, cleanEnv, command } from './runtime.mjs'
const run = promisify(execFile)
// On a Mac without developer tools /usr/bin/git only opens Apple's installer
// dialog. Look before calling it, so opening a folder never triggers that.
let tools
const available = () => {
  if (process.platform !== 'darwin' || bin('git') !== 'git') return true
  const first = (process.env.PATH || '').split(':').find((dir) => dir && existsSync(join(dir, 'git')))
  if (first !== '/usr/bin') return !!first
  if (tools) return tools
  const pending = run('/usr/bin/xcode-select', ['-p'], { timeout: 5000 }).then(
    () => true,
    () => {
      // Check again next time: the user may install them while we run.
      tools = null
      return false
    },
  )
  return (tools = pending)
}
export const git = (cwd, ...args) => runGit(cwd, args)
export async function runGit(cwd, args, index) {
  if (!(await available())) throw Object.assign(Error('没有安装 Git'), { code: 'ENOENT' })
  const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([key]) => !/^GIT_/i.test(key)))
  if (index) env.GIT_INDEX_FILE = index
  const { stdout } = await run(
    ...command('git', [
      '--no-optional-locks',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'submodule.recurse=false',
      '-c',
      'advice.detachedHead=false',
      ...args,
    ]),
    {
      windowsHide: true,
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
    },
  )
  return stdout.replace(/\r?\n$/, '')
}
