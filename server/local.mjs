import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { check } from './store.mjs'
import { bin, cleanEnv } from './runtime.mjs'
import { codexChat } from './codex.mjs'
export { bin, cleanEnv }
const configValues = (opt) => (opt?.options || []).flatMap((o) => o.options || [o])
const thoughtOption = (options) =>
  options?.find((o) => o.category === 'thought_level' || ['reasoning_effort', 'thought_level'].includes(o.id))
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
      rmSync(temp, { force: true, recursive: true })
    }
  }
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
          ...(effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(effort)] : []),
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
      clientInfo: { name: 'ok-harness', version: '0.3.0' },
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
        if (!current && (m.value.includes('deepseek-account') || id === 'antigravity')) {
          try {
            const res = await conn.setSessionConfigOption({ sessionId, configId: opt.id, value: m.value })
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
    const { usage } = await conn.prompt({
      sessionId,
      prompt: [
        { type: 'text', text: prompt },
        ...images.map((f) => ({ type: 'image', data: f.data, mimeType: f.type })),
      ],
    })
    if (usage)
      meter?.report({
        source: 'ACP',
        input: usage.inputTokens,
        output: usage.outputTokens,
        cached: usage.cachedReadTokens,
        reasoning: usage.thoughtTokens,
      })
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
    rmSync(temp, { force: true, recursive: true })
  }
}
