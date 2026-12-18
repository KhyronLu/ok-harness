import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { check } from './store.mjs'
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
export async function answer(id, prompt, model, signal, delta = () => {}, listOnly = false) {
  check(['codex', 'antigravity', 'dsh'].includes(id) && !/claude|anthropic/i.test(model), '运行成员未启用')
  const cwd = mkdtempSync(join(tmpdir(), 'okh-')),
    file = join(cwd, 'answer')
  const args =
    id === 'codex'
      ? [
          'exec',
          '--ignore-user-config',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '--skip-git-repo-check',
          '-o',
          file,
          ...(model ? ['-m', model] : []),
          '-',
        ]
      : id === 'antigravity'
        ? ['acp', '--sandbox', '--include-default-customizations=false']
        : ['--profile', 'acp']
  const p = spawn(bin(id), args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'ignore'] })
  p.stdin.on('error', () => {})
  let response = ''
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(180000)])
  const stopped = new Promise((_, reject) => {
    p.on('error', () => reject(new Error('未找到 ' + id)))
    timeout.addEventListener('abort', () => reject(new Error('已停止或响应超时')), { once: true })
  })
  async function request() {
    if (id === 'codex') {
      p.stdout.resume()
      const done = new Promise((resolve) => p.once('exit', resolve))
      p.stdin.end(prompt)
      check((await done) === 0 && existsSync(file), 'Codex 未返回文本，请检查 CLI 登录、模型或额度')
      return readFileSync(file, 'utf8').trim()
    }
    const conn = new ClientSideConnection(
      () => ({
        requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: async ({ update: u }) => {
          if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
            response += u.content.text
            delta(response)
          }
        },
      }),
      ndJsonStream(Writable.toWeb(p.stdin), Readable.toWeb(p.stdout)),
    )
    await conn.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'ok-harness', version: '0.1' },
    })
    const s = await conn.newSession({ cwd, mcpServers: [] })
    const { sessionId } = s
    if (listOnly) {
      const opt = s.configOptions?.find((o) => o.category === 'model' || o.id === 'model')
      return (opt?.options || [])
        .flatMap((o) => o.options || [o])
        .map((m) => ({ id: m.value, label: m.name, isDefault: m.value === opt.currentValue }))
    }
    const mode = s.modes?.availableModes?.find((m) => /^(plan|read-only)$/i.test(m.id))
    if (mode) await conn.setSessionMode({ sessionId, modeId: mode.id })
    const opt = s.configOptions?.find((o) => o.category === 'model' || o.id === 'model')
    if (model && opt && opt.currentValue !== model)
      await conn.setSessionConfigOption({ sessionId, configId: opt.id, value: model })
    else if (model && !opt) check(false, '当前 ACP 未提供模型选择')
    await conn.prompt({ sessionId, prompt: [{ type: 'text', text: prompt }] })
    return response.trim()
  }
  try {
    return await Promise.race([request(), stopped])
  } finally {
    p.stdin.destroy()
    p.kill()
    setTimeout(() => {
      if (p.exitCode === null && !p.signalCode) p.kill('SIGKILL')
    }, 1500).unref()
    rmSync(cwd, { force: true, recursive: true })
  }
}
