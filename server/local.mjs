import pkg from '../package.json' with { type: 'json' }
import { claudeCode, codeId } from './claude-code.mjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { cliGenerations } from './powertools.mjs'
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { check } from './store.mjs'
import { bin, cleanEnv, command } from './runtime.mjs'
import { codexChat } from './codex.mjs'
export { bin, cleanEnv }
const configValues = (opt) => (opt?.options || []).flatMap((o) => o.options || [o])
const thoughtOption = (options) =>
  options?.find((o) => o.category === 'thought_level' || ['reasoning_effort', 'thought_level'].includes(o.id))
export const workBuddyModel = (id) =>
  /workbuddy\/(hy4|glm-|kimi-|minimax-|deepseek-|step-|mimo-|space-bunny)/i.test(id)
// ACP agents often spend several minutes reading a project before replying.
// Keep the caller's abort signal authoritative while allowing a longer single turn.
export const ACP_TIMEOUT_MS = 10 * 60 * 1000
// A terminating Windows CLI may still hold its working directory briefly.
const cleanup = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
function effortInfo(config) {
  const option = thoughtOption(config)
  return {
    efforts: configValues(option)
      .filter((v) => v.value)
      .map((v) => ({ value: v.value, label: v.name || v.value })),
    defaultEffort: option?.currentValue,
  }
}
export async function answer(
  id,
  prompt,
  model,
  signal,
  delta = () => {},
  listOnly = false,
  effort = '',
  options = {},
) {
  if (id === codeId) {
    signal.throwIfAborted()
    return claudeCode({ prompt, model, signal, delta, effort, options })
  }
  check(['codex', 'antigravity', 'dsh'].includes(id) && !/claude|anthropic/i.test(model), '运行成员未启用')
  signal.throwIfAborted()
  const { images = [], meter } = options
  const temp = mkdtempSync(join(tmpdir(), 'okh-')),
    cwd = options.cwd || temp,
    file = join(temp, 'answer')
  if (id === 'codex' && options.chat) {
    try {
      const paths = images.map((f, n) => {
        const path = join(temp, 'image-' + n + '.' + f.type.split('/')[1])
        writeFileSync(path, Buffer.from(f.data, 'base64'), { mode: 0o600, flag: 'wx' })
        return path
      })
      return await codexChat({
        cwd,
        prompt,
        model,
        signal,
        delta,
        effort,
        images: paths,
        sandbox: options.sandbox,
        meter,
      })
    } finally {
      await cleanup(temp)
    }
  }
  const args =
    id === 'codex'
      ? [
          'exec',
          '--json',
          '--ignore-user-config',
          '--ephemeral',
          '--sandbox',
          'read-only',
          '--skip-git-repo-check',
          '-o',
          file,
          ...(model ? ['-m', model] : []),
          ...(effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(effort)] : []),
          '-',
        ]
      : id === 'antigravity'
        ? ['acp', '--sandbox', '--include-default-customizations=false']
        : ['--profile', 'acp']
  let p
  try {
    p = spawn(...command(id, args), { cwd, env: cleanEnv(id), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  } catch (err) {
    await cleanup(temp)
    throw err
  }
  p.stdin.on('error', () => {})
  let response = '',
    refused = 0
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(ACP_TIMEOUT_MS)])
  const stopped = new Promise((_, reject) => {
    p.on('error', () => reject(new Error('未找到 ' + id)))
    timeout.addEventListener('abort', () => reject(new Error('已停止或响应超时')), { once: true })
  })
  async function request() {
    if (id === 'codex') {
      let pendingText
      const lines = createInterface({ input: p.stdout })
      lines.on('line', (line) => {
        if (line.length > 256_000 || !/turn\.completed|item\.(?:started|completed)/.test(line)) return
        try {
          const { type, usage, item } = JSON.parse(line)
          if (item && (type === 'item.started' || type === 'item.completed')) {
            const ended = type === 'item.completed'
            const kind = {
              command_execution: 'commandExecution',
              mcp_tool_call: 'mcpToolCall',
              file_change: 'fileChange',
              web_search: 'webSearch',
              collab_tool_call: 'collabAgentToolCall',
            }[item.type]
            if ((ended && item.type === 'agent_message') || kind) {
              if (pendingText) meter?.tools?.note(pendingText)
              pendingText = undefined
              if (kind)
                meter?.tools?.codex(
                  {
                    id: item.id,
                    type: kind,
                    command: item.command,
                    status: item.status,
                    exitCode: item.exit_code,
                    tool: item.tool,
                  },
                  ended,
                )
              else if (item.phase === 'commentary') meter?.tools?.note(item.text)
              else pendingText = item.text
            }
          }
          if (type === 'turn.completed' && usage)
            meter?.report({
              source: 'Codex CLI',
              input: usage.input_tokens,
              output: usage.output_tokens,
              cached: usage.cached_input_tokens,
              reasoning: usage.reasoning_output_tokens,
            })
        } catch {
          /* Non-JSON diagnostics must not enter usage history. */
        }
      })
      const done = new Promise((resolve) => p.once('close', resolve))
      p.stdin.end(prompt)
      check((await done) === 0 && existsSync(file), 'Codex 未返回文本，请检查 CLI 登录、模型或额度')
      return readFileSync(file, 'utf8').trim()
    }
    const conn = new ClientSideConnection(
      () => ({
        requestPermission: async ({ toolCall, options }) => {
          refused++
          meter?.tools?.denied(toolCall)
          const reject = options?.find((x) => x.kind === 'reject_once')
          return {
            outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' },
          }
        },
        sessionUpdate: async ({ update: u }) => {
          if (u.sessionUpdate === 'tool_call' && response.trim()) {
            meter?.tools?.note(response)
            response = ''
            delta('')
          }
          meter?.tools?.acp(u)
          if (u.sessionUpdate === 'usage_update')
            meter?.report({ source: 'ACP', used: u.used, window: u.size })
          if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
            response += u.content.text
            delta(response)
          }
        },
      }),
      ndJsonStream(Writable.toWeb(p.stdin), Readable.toWeb(p.stdout)),
    )
    const info = await conn.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'ok-harness', version: pkg.version },
    })
    check(
      !images.length || info.agentCapabilities?.promptCapabilities?.image,
      '该 Agent 未启用图片能力，未发送消息',
    )
    const s = await conn.newSession({ cwd, mcpServers: [] })
    const { sessionId } = s
    if (listOnly) {
      const opt = s.configOptions?.find((o) => o.category === 'model' || o.id === 'model')
      const items = configValues(opt).filter(
        (m) => !/claude|anthropic|workbuddy\/auto/i.test(m.value + m.name),
      )
      const entries = []
      for (const m of items) {
        const current = m.value === opt.currentValue
        let detail = current ? effortInfo(s.configOptions) : {}
        // Some account-backed models exist in ACP but not in Orca's cached list.
        // Ask this temporary, unprompted session about those specific models.
        if (
          !current &&
          (m.value.includes('deepseek-account') || workBuddyModel(m.value) || id === 'antigravity')
        ) {
          try {
            const res = await conn.setSessionConfigOption({ sessionId, configId: opt.id, value: m.value })
            if (res.configOptions?.some((o) => o.id === opt.id && o.currentValue === m.value))
              detail = effortInfo(res.configOptions)
          } catch {}
        }
        entries.push({ id: m.value, label: m.name, isDefault: current, ...detail })
      }
      return entries
    }
    const mode = s.modes?.availableModes?.find((m) => /^(plan|read-only)$/i.test(m.id))
    if (mode) await conn.setSessionMode({ sessionId, modeId: mode.id })
    const opt = s.configOptions?.find((o) => o.category === 'model' || o.id === 'model')
    let config = s.configOptions
    if (model && opt && opt.currentValue !== model) {
      const selected = await conn.setSessionConfigOption({ sessionId, configId: opt.id, value: model })
      config = selected.configOptions
      check(
        config?.some((o) => o.id === opt.id && o.currentValue === model),
        '当前模型未生效，请刷新成员',
      )
    } else if (model && !opt) check(false, '当前 ACP 未提供模型选择')
    if (effort) {
      const thought = thoughtOption(config)
      check(
        thought && configValues(thought).some((o) => o.value === effort),
        '该模型当前不支持所选推理强度，请刷新',
      )
      if (thought.currentValue !== effort) {
        const selected = await conn.setSessionConfigOption({ sessionId, configId: thought.id, value: effort })
        check(thoughtOption(selected.configOptions)?.currentValue === effort, '推理强度未生效，请重新选择')
      }
    }
    meter?.start(model)
    const spent = {}
    const turn = async (content) => {
      const { usage } = await conn.prompt({ sessionId, prompt: content })
      if (!usage) return
      const add = (key, n) => Number.isSafeInteger(n) && (spent[key] = (spent[key] || 0) + n)
      add('input', usage.inputTokens)
      add('output', usage.outputTokens)
      add('cached', usage.cachedReadTokens)
      add('reasoning', usage.thoughtTokens)
      meter?.report({ source: 'ACP', ...spent })
    }
    await turn([
      { type: 'text', text: prompt },
      ...images.map((f) => ({ type: 'image', data: f.data, mimeType: f.type })),
    ])
    // Every permission request is refused. An agent that stops silently after
    // a refused command gets one more turn to finish with its read tools.
    if (!response.trim() && refused)
      await turn([
        {
          type: 'text',
          text: '刚才的操作需要额外权限，已被拒绝：本轮不能运行命令或写入。请改用读取文件的工具继续，或根据已读到的内容直接回答，并说明哪些地方未能核实。',
        },
      ])
    if (id === 'antigravity' && meter?.generations) meter.generations(await cliGenerations(sessionId))
    if (!response.trim() && meter?.tools?.read().tools?.some((t) => t.state === 'denied'))
      check(false, '本轮工具需要额外权限，已拒绝。可附上所需文件或给出项目内相对路径。', 403)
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
    await cleanup(temp)
  }
}
