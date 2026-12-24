// The user installs and authenticates Anthropic's unmodified CLI. Never read
// Desktop tokens, implement an OAuth flow, or forward credentials over HTTP.
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, readdir, rm, access } from 'node:fs/promises'
import { promisify } from 'node:util'
import { windows as isWindows, windowsClaude } from './windows.mjs'
import { cleanEnv } from './runtime.mjs'
import { check } from './store.mjs'
import { resolveRequestSpeed } from '../vendor/agy-powertools/speed.mjs'

const exec = promisify(execFile)
const restriction = ['--restricted', '--safe-mode', '--strict-mcp-config']
const aliases = ['default', 'sonnet', 'opus', 'haiku']
const levels = ['low', 'medium', 'high', 'xhigh', 'max']
export const codeId = 'claude-code'
export function codeAgent(enabled) {
  return {
    id: codeId,
    name: 'Claude Code',
    disabled: !enabled,
    native: false,
    model: 'default',
    models: aliases.map((id, i) => ({
      id,
      label: ['Claude Default', 'Claude Sonnet', 'Claude Opus', 'Claude Haiku'][i],
      efforts: (id === 'default' ? [] : id === 'opus' ? levels : levels.slice(0, 3)).map((value) => ({
        value,
        label: value,
      })),
    })),
  }
}
// The broad nonessential-traffic switch disables /usage as well. Do not
// override a user's own choice. For an explicit limit query, opt out of
// reporting separately so the CLI can return the requested data.
const codeEnv = (quota = false) => ({
  ...cleanEnv(codeId),
  ...(quota
    ? { DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' }
    : { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }),
  DISABLE_AUTOUPDATER: '1',
})
async function installedCLI() {
  if (isWindows) return windowsClaude(cleanEnv())
  if (process.platform !== 'darwin') return
  const folder = join(homedir(), 'Library/Application Support/Claude/claude-code')
  const versions = (await readdir(folder).catch(() => []))
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .slice(0, 4)
  const files = [join(homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
  for (const v of versions) {
    for (const dir of (await readdir(join(folder, v)).catch(() => []))
      .filter((d) => /^[a-f0-9]{8,64}$/i.test(d))
      .slice(0, 4))
      files.push(join(folder, v, dir, 'claude.app/Contents/MacOS/claude'))
  }
  for (const file of files) {
    try {
      await access(file, 1)
      await exec(
        '/usr/bin/codesign',
        [
          '--verify',
          '--strict',
          '-R=anchor apple generic and identifier "com.anthropic.claude-code" and certificate leaf[subject.OU] = "Q6L2SF6YDW"',
          file,
        ],
        { env: { PATH: '/usr/bin:/bin' }, timeout: 5000 },
      )
      return file
    } catch {
      /* Unsigned wrappers are never executed. */
    }
  }
}
// Only these fields may be returned to the local UI. Discard stdout, stderr,
// account IDs, email and config paths even when auth status exits non-zero.
export function authSummary(raw) {
  let status
  try {
    status = JSON.parse(raw)
  } catch {
    return { state: 'unavailable' }
  }
  if (status?.loggedIn === false) return { state: 'signed-out' }
  if (status?.loggedIn !== true) return { state: 'unavailable' }
  const method = status.authMethod
  const label =
    method === 'claude.ai'
      ? 'claude.ai'
      : method === 'oauth_token'
        ? 'Claude Code OAuth'
        : method === 'third_party'
          ? '组织服务'
          : method === 'api_key' || method === 'api_key_helper'
            ? 'API Key'
            : null
  if (!label) return { state: 'unavailable' }
  return { state: 'ready', method, label }
}
async function inspect() {
  const file = await installedCLI()
  if (!file) return { status: { state: 'missing' } }
  const opts = { windowsHide: true, env: codeEnv(), cwd: homedir(), timeout: 8500, maxBuffer: 65536 }
  const help = await exec(file, ['--help'], opts).catch(() => null)
  if (!help || !restriction.every((flag) => help.stdout.includes(flag)))
    return { status: { state: 'upgrade' } }
  const { stdout } = await exec(file, [...restriction, 'auth', 'status', '--json'], opts).catch((e) => ({
    stdout: e.stdout,
  }))
  const status = authSummary(stdout)
  if (status.state === 'signed-out') status.login = isWindows ? "& '" + file.replaceAll("'", "''") + "' auth login" : "'" + file.replaceAll("'", "'\\''") + "' auth login"
  return { file, status }
}
export const probeCode = async () => (await inspect()).status

const valid = (n) => Number.isSafeInteger(n) && n >= 0
const actualModel = (m) =>
  typeof m === 'string' && /^claude-(?:opus|sonnet|haiku|fable)[a-z0-9.-]{0,40}$/.test(m) ? m : undefined
export function codeUsage(u) {
  if (!valid(u?.input_tokens) || !valid(u?.output_tokens)) return null
  const cached = u.cache_read_input_tokens,
    written = u.cache_creation_input_tokens
  // Claude reports these separately. Missing fields cannot be treated as
  // explicit cache misses, nor can the residual alone represent total input.
  const exact = valid(cached) && valid(written)
  return {
    input: exact ? u.input_tokens + cached + written : undefined,
    cached: exact ? cached : undefined,
    written: exact ? written : undefined,
    output: u.output_tokens,
  }
}
const windows = {
  five_hour: '5h',
  seven_day: 'weekly',
  seven_day_opus: '每周 Opus',
  seven_day_sonnet: '每周 Sonnet',
  seven_day_overage_included: '每周额外用量',
  overage: '额外用量',
}
export function codeLimit(info) {
  if (
    !info ||
    !Object.hasOwn(windows, info.rateLimitType) ||
    !['allowed', 'allowed_warning', 'rejected'].includes(info.status)
  )
    return
  const reset = info.resetsAt
  if (!valid(reset) || reset < 1e9 || reset > 1e10) return
  // Not all subscription events disclose utilization. A warning is not an
  // exact remaining percentage. No separate quota or OAuth requests.
  return {
    group: 'Claude Code',
    window: windows[info.rateLimitType],
    reset: reset * 1000,
    remaining: null,
    status: info.status,
  }
}

export function codeStream({ meter, delta = () => {}, limit, now = Date.now }) {
  let usage,
    current,
    began = now(),
    text = '',
    result,
    actual,
    failed = false,
    invalid = false
  const events = [],
    seen = new Set()
  function push(pkt) {
    if (pkt?.type === 'rate_limit_event') {
      const info = codeLimit(pkt.rate_limit_info)
      if (info) limit?.(info)
    }
    if (pkt?.type === 'stream_event') {
      const e = pkt.event
      if (e?.type === 'message_start') {
        if (current) invalid = true
        current = { ...e.message?.usage }
        if (seen.has(e.message?.id) || !e.message?.id) invalid = true
        seen.add(e.message?.id)
        actual = actualModel(e.message?.model)
        text = ''
      } else if (e?.type === 'message_delta' && current) Object.assign(current, e.usage)
      else if (
        e?.type === 'content_block_delta' &&
        e.delta?.type === 'text_delta' &&
        typeof e.delta.text === 'string'
      ) {
        text = (text + e.delta.text).slice(0, 60000)
        if (text) delta(text)
      } else if (e?.type === 'message_stop' && current) {
        const u = codeUsage(current),
          at = now(),
          durationMs = Math.max(1, at - began)
        if (u && valid(u.input))
          events.push({
            ...u,
            at,
            durationMs,
            model: actual,
            ...resolveRequestSpeed({ outputTokens: u.output, durationMs }),
          })
        else invalid = true
        current = null
        began = at
      }
    }
    if (['assistant', 'user'].includes(pkt?.type) && Array.isArray(pkt.message?.content)) {
      if (pkt.type === 'assistant' && pkt.message.content.some((b) => b?.type === 'tool_use')) {
        meter?.tools?.note(
          text ||
            pkt.message.content
              .filter((b) => b?.type === 'text')
              .map((b) => b.text)
              .join('\n'),
        )
        if (text) delta('')
        text = ''
      }
      for (const b of pkt.message.content) {
        if (b?.type === 'tool_use' && typeof b.id === 'string')
          meter?.tools?.acp({
            sessionUpdate: 'tool_call',
            toolCallId: b.id,
            kind: b.name === 'Read' ? 'read' : 'search',
            rawInput: { file_path: b.input?.file_path },
          })
        if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string')
          meter?.tools?.acp({
            sessionUpdate: 'tool_call_update',
            toolCallId: b.tool_use_id,
            status: b.is_error ? 'failed' : 'completed',
          })
      }
    }
    if (pkt?.type === 'result') {
      usage = codeUsage(pkt.usage)
      failed = !!pkt.is_error || pkt.subtype !== 'success'
      result = typeof pkt.result === 'string' ? pkt.result.trim() : ''
      const models = Object.keys(pkt.modelUsage || {})
      if (models.length === 1) actual = actualModel(models[0]) || actual
      if (usage) {
        const reconciled =
          !invalid &&
          !current &&
          events.length &&
          ['input', 'cached', 'written', 'output'].every(
            (key) => events.reduce((n, e) => n + e[key], 0) === usage[key],
          )
        meter?.claude?.(usage, reconciled ? events : [], actual)
      }
    }
  }
  return {
    push,
    finish(ok) {
      if (!ok || failed || !result)
        throw Object.assign(new Error('Claude Code 未完成，请检查本人登录、权限、额度或轮次上限。未自动重发。'), {
          status: 502,
          detail: failed ? result : undefined,
        })
      return result
    },
  }
}
export function codeArgs(model, effort, read, resume) {
  if (resume !== undefined)
    check(read && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(resume), '无法确认原 Claude Code 会话')
  check(
    aliases.includes(model) &&
      (!effort ||
        codeAgent(true)
          .models.find((m) => m.id === model)
          .efforts.some((x) => x.value === effort)),
    'Claude Code 模型或推理强度无效',
  )
  return [
    ...restriction,
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...(resume ? ['--resume', resume] : ['--no-session-persistence']),
    '--disable-slash-commands',
    '--permission-mode',
    'dontAsk',
    '--max-turns',
    read ? '6' : '1',
    ...(model === 'default' ? [] : ['--model', model]),
    ...(effort ? ['--effort', effort] : []),
    '--tools',
    read ? 'Read,Glob,Grep' : '',
  ]
}
let occupied = false
export async function claudeCode({ prompt, model, signal, delta, effort, options }) {
  const { meter, codeMethod, onLimit, cwd, chat, images, sandbox } = options
  check(codeMethod && !images?.length && sandbox === 'read-only', 'Claude Code 仅支持本机只读访问', 403)
  check(!occupied, 'Claude Code 正在回复，请等本轮结束', 409)
  const read = !!(cwd && chat)
  const args = codeArgs(model, effort, read, options.resume)
  occupied = true
  let temp, p
  try {
    const { file, status } = await inspect()
    check(
      status.state === 'ready' && status.method === codeMethod,
      'Claude Code 登录或计费方式已变化，请在设置中重新确认',
      403,
    )
    if (!read) temp = await mkdtemp(join(tmpdir(), 'okh-code-'))
    const abort = AbortSignal.any([signal, AbortSignal.timeout(180000)])
    abort.throwIfAborted()
    meter?.start(model)
    const stream = codeStream({ meter, delta, limit: onLimit })
    p = spawn(file, args, {
      windowsHide: true,
      cwd: temp || cwd,
      env: codeEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
      signal: abort,
      killSignal: 'SIGKILL',
    })
    p.stdin.on('error', () => {})
    const closed = new Promise((resolve) => {
      p.on('error', () => resolve(false))
      p.once('close', (code) => resolve(code === 0))
    })
    const input = createInterface({ input: p.stdout })
    p.stdin.end(prompt)
    for await (const line of input) {
      if (line.length > 2e6) continue
      let packet
      try {
        packet = JSON.parse(line)
      } catch {
        continue
      }
      if (options.resume && packet.session_id)
        check(packet.session_id === options.resume, 'Claude Code 返回了其他会话，请核对原记录', 409)
      stream.push(packet)
    }
    const ok = await closed
    check(!abort.aborted, 'Claude Code 已停止或超时', 408)
    return stream.finish(ok)
  } finally {
    if (p && p.exitCode === null && p.signalCode === null) p.kill('SIGKILL')
    occupied = false
    if (temp) await rm(temp, { force: true, recursive: true, maxRetries: 5, retryDelay: 60 })
  }
}

// Structured /usage, defined by SDKControlGetUsageRequest in the public
// @anthropic-ai/claude-agent-sdk 0.3.353 types. Experimental. The CLI alone
// authenticates this question. Send no user message and never retry via HTTP.
export function codeWindows(reply) {
  const data = reply?.rate_limits_available && reply.rate_limits
  if (!data) return []
  const rows = Object.entries({
    ...windows,
    seven_day_oauth_apps: '每周 OAuth 应用',
    seven_day_cowork: '每周 Cowork',
  }).map(([key, window]) => [window, data[key]])
  if (Array.isArray(data.model_scoped)) {
    for (const x of data.model_scoped.slice(0, 16)) {
      const model = String(x?.display_name || '').match(
        /^(?:Claude )?(?:Opus|Haiku|Sonnet|Fable)(?: [0-9.]+)?$/i,
      )
      if (model) rows.push([model[0], x])
    }
  }
  return rows.flatMap(([window, row]) => {
    if (!row || typeof row !== 'object') return []
    const validPct = (n) => Number.isFinite(n) && n >= 0 && n <= 100
    const used =
      row.utilization === 100
        ? 100
        : validPct(row.utilization_precise)
          ? row.utilization_precise
          : validPct(row.utilization)
            ? row.utilization
            : null
    const reset = typeof row.resets_at === 'string' ? Date.parse(row.resets_at) : NaN
    if (used == null && !Number.isFinite(reset)) return []
    return [
      {
        group: 'Claude Code',
        window,
        remaining: used === null ? null : Math.round(10 * (100 - used)) / 10,
        reset: Number.isFinite(reset) ? reset : null,
      },
    ]
  })
}
export async function codeQuota() {
  const { file, status } = await inspect()
  check(file && status.method === 'claude.ai', '需要 Claude Code 本人订阅登录')
  const temp = await mkdtemp(join(tmpdir(), 'okh-quota-'))
  try {
    const args = [
      ...restriction,
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--no-session-persistence',
      '--disable-slash-commands',
      '--permission-mode',
      'dontAsk',
      '--tools',
      '',
    ]
    const out = exec(file, args, {
      windowsHide: true,
      env: codeEnv(true),
      cwd: temp,
      timeout: 12000,
      maxBuffer: 512 * 1024,
      killSignal: 'SIGKILL',
    })
    out.child.stdin.on('error', () => {})
    out.child.stdin.end(
      JSON.stringify({
        type: 'control_request',
        request_id: 'usage',
        request: { subtype: 'get_usage', skip_behaviors: true },
      }) + '\n',
    )
    const { stdout } = await out
    for (const line of stdout.split('\n')) {
      let packet
      try {
        packet = JSON.parse(line)
      } catch {
        continue
      }
      if (
        packet?.type === 'control_response' &&
        packet.response?.request_id === 'usage' &&
        packet.response?.subtype === 'success'
      ) {
        return codeWindows(packet.response.response)
      }
    }
    return []
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
  }
}
