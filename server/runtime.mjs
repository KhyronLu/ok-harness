import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
const candidates = {
  codex: [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
  ],
  antigravity: [join(homedir(), '.local/bin/agy')],
  dsh: ['/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'],
  orca: ['/opt/homebrew/bin/orca', '/Applications/Orca.app/Contents/Resources/bin/orca'],
}
export const bin = (id) => candidates[id]?.find(existsSync) || (id === 'antigravity' ? 'agy' : id)
export function cleanEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^OKH_|^ORCA_|^CODEX_(THREAD|INTERNAL|SHELL|APP_SERVER)|^GROK_/i.test(k),
    ),
  )
}
