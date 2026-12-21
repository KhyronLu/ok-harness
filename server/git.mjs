import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cleanEnv, command } from './runtime.mjs'
const run = promisify(execFile)
export const git = (cwd, ...args) => runGit(cwd, args)
export async function runGit(cwd, args, index) {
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
