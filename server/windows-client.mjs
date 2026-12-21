// Only the bundled desktop host (or our own Release build in a source checkout)
// receives the request. Never resolve a provider executable from PATH here.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cleanEnv } from './runtime.mjs'

const host = fileURLToPath(new URL('../OK Harness.exe', import.meta.url))
const development = fileURLToPath(new URL('../windows/bin/Release/net48/OK Harness.exe', import.meta.url))
export function windowsControl(input) {
  const exe = existsSync(host) ? host : development
  if (!existsSync(exe)) return Promise.resolve('bridge')
  return new Promise((resolve) => {
    const child = execFile(exe, ['--window-control'], {
      windowsHide: true,
      env: cleanEnv(),
      timeout: input.command === 'clients' ? 6000 : 30000,
      maxBuffer: 256,
    }, (error, stdout) => resolve(error ? 'uncertain' : stdout.trim()))
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(input))
  })
}

export async function windowsClients() {
  const result = await windowsControl({ command: 'clients' })
  return ['codex', 'antigravity'].filter((name) => result.split(',').includes(name))
}
