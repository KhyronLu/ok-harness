import { existsSync, accessSync, constants, statSync } from 'node:fs'
import { join, isAbsolute, delimiter } from 'node:path'
import { homedir } from 'node:os'
import { windows, windowsCommand } from './windows.mjs'
const candidates = {
  codex: [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
  ],
  antigravity: [join(homedir(), '.local/bin/agy')],
  dsh: ['/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'],
  orca: ['/opt/homebrew/bin/orca', '/Applications/Orca.app/Contents/Resources/bin/orca'],
}
const commandName = (id) => (id === 'antigravity' ? 'agy' : id)
export const bin = (id) => windows
  ? windowsCommand(commandName(id))?.[0]
  : candidates[id]?.find(existsSync) || commandName(id)

// Never let Windows resolve an executable relative to the active project.
export function command(id, args) {
  if (id === 'codex' && process.env.OKH_CODEX_CLI === 'off') throw Error('已禁用 Codex CLI')
  if (!windows) return [bin(id), args]
  const found = windowsCommand(commandName(id))
  if (!found) throw Error('未检测到 ' + id + '，请安装官方 CLI 并检查 PATH')
  return [found[0], [...found[1], ...args]]
}

export function installed(id) {
  if (id === 'codex' && process.env.OKH_CODEX_CLI === 'off') return false
  const tool = bin(id)
  if (!tool) return false
  const paths = isAbsolute(tool)
    ? [tool]
    : (process.env.PATH || '')
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, tool))
  return paths.some((file) => {
    try {
      accessSync(file, constants.X_OK)
      return statSync(file).isFile()
    } catch {
      return false
    }
  })
}

// Never forward the relay keys, Git integration tokens or API keys for an
// unrelated provider to CLI helpers. Provider logins still live in their own
// apps. This is hygiene, not an OS sandbox or a boundary against the Mac user.
const providerKeys = {
  'claude-code': ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  codex: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
  antigravity: ['ANTIGRAVITY_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  dsh: ['DEEPSEEK_API_KEY', 'DSH_API_KEY', 'WORKBUDDY_API_KEY'],
}
export function cleanEnv(provider, env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      if (
        /^(?:OKH_|ORCA_|CODEX_(?:THREAD|INTERNAL|SHELL|APP_SERVER)|GROK_|GIT_CONFIG_|GITHUB_|GH_TOKEN|NPM_CONFIG_.*AUTH)/i.test(
          name,
        )
      )
        return false
      if (
        /(?:^|_)(?:API_?KEY|OAUTH|AUTH|AUTHORIZATION|COOKIE|TOKEN|PASSWORD|PASSWD|SECRET|PRIVATE_KEY|ACCESS_KEY(?:_ID)?)(?:_|$)/i.test(
          name,
        )
      )
        return providerKeys[provider]?.includes(name) === true
      return true
    }),
  )
}
