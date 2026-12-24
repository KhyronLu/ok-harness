// Persist numerical observations only. Do not serialize the room, prompts,
// tool labels, raw upstream errors, CLI session IDs or account details.
import { hash, storageIssue } from './store.mjs'
import { turnMeter } from './usage.mjs'

export const count = (n) => (Number.isSafeInteger(n) && n >= 0 && n <= 100_000_000_000 ? n : null)
export const number = (n) => (Number.isFinite(n) && n >= 0 && n <= 10 ** 14 ? n : null)
export function label(value, fallback = '') {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9 _+().:/·-]{0,87}$/.test(value) ||
    /(?:^|[^a-z])(?:sk-|gh[pousr]_|eyJ|github_pat_|bearer |https?:|token|api.key|password)|\/\/|[A-Za-z0-9_-]{52}/i.test(
      value,
    )
  )
    return fallback
  return value
}
export const alias = (source, id) =>
  typeof id === 'string' && id && id.length <= 240 ? hash(source + ':' + id).slice(0, 10) : ''
export function failureKind(reason) {
  const text = typeof reason === 'string' ? reason.slice(0, 1200) : ''
  if (/429|resource.exhausted|rate.limit|quota|额度|限流/i.test(text)) return 'limit'
  if (/401|403|invalid.grant|unauth|login|sign.in|登录|权限/i.test(text)) return 'access'
  if (/timed?.out|timeout|deadline|超时/i.test(text)) return 'timeout'
  if (/network|connect|socket|ECONN|网络|连接/i.test(text)) return 'network'
  if (/\b5\d\d\b|unavailable|overloaded|繁忙/i.test(text)) return 'service'
  return 'other'
}
export function numbers(u) {
  const input = count(u.input),
    cached = count(u.cached)
  return {
    input,
    cached: input != null && !u.estimatedInput && cached != null && cached <= input ? cached : null,
    ...(count(u.written) != null ? { written: u.written } : {}),
    output: count(u.output),
    reasoning: count(u.reasoning),
    durationMs: number(u.durationMs),
    ttftMs: number(u.ttftMs),
    tps: number(u.tps),
    wholeTps: number(u.wholeTps),
    streamed: u.tpsMode === 'stream',
    estimatedInput: !!u.estimatedInput,
    estimatedOutput: !!u.estimatedOutput,
    retries: count(u.retries) ?? 0,
  }
}
const providers = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  workbuddy: 'WorkBuddy',
  dsh: 'DeepSeek',
  grok: 'Grok',
  'gemini-mac': 'Gemini',
}
const choose = (obj, key, fallback) => (Object.hasOwn(obj, key) ? obj[key] : fallback)
export function usageEvent(
  room,
  u,
  { provider, phase, status = 'success', channel = 'direct', step, unit = 'turn' } = {},
) {
  const p = provider || u.member
  return {
    at: u.at,
    session: alias('room', room.id),
    channel,
    provider: choose(providers, p, channel === 'desktop' ? 'Grok' : 'Bot'),
    phase: phase || (room.group ? room.phase || (room.review ? 'review' : 'group') : room.kind),
    status,
    unit,
    step,
    model: label(u.model, 'Default'),
    effort: label(room.efforts?.[u.member]),
    source: ['Codex', 'Codex CLI', 'ACP', 'Antigravity CLI', 'Claude Code'].includes(u.source)
      ? u.source
      : 'estimate',
    ...numbers(u),
  }
}
export function recordTurn(s, room, meter, reply, member, { signal, failed, phase, provider, channel } = {}) {
  const result = { ...meter.finish(reply || ''), member, at: Date.now() }
  const status =
    signal?.aborted && signal.reason?.name !== 'TimeoutError' ? 'cancelled' : failed ? 'error' : 'success'
  if (status !== 'success') {
    // An aborted call can have consumed tokens. Only charge reported amounts.
    if (result.estimatedInput) result.input = undefined
    if (result.estimatedOutput) result.output = undefined
  }
  // Losing a statistics row must not lose the reply it describes.
  try {
    saveEvents(s, room, meter, member, result, { status, failed, phase, provider, channel })
  } catch (err) {
    if (!storageIssue(err)) throw err
  }
  return result
}
function saveEvents(s, room, meter, member, result, { status, failed, phase, provider, channel }) {
  const parts = meter.requests()
  const items = parts.length ? parts : [result]
  const q = s.db.prepare('INSERT INTO usage_events(at,body) VALUES (?,?)')
  for (const [i, item] of items.entries()) {
    const event = usageEvent(
      room,
      {
        ...item,
        at: item.at || result.at,
        member,
        model: item.model || result.model,
        source: result.source,
      },
      {
        provider,
        channel,
        phase,
        status: item.failed ? 'error' : i === items.length - 1 ? status : 'success',
        unit: parts.length ? 'request' : 'turn',
        step: parts.length ? i + 1 : undefined,
      },
    )
    // Local conversations may use a new ephemeral transport on each turn.
    // Keep those separate when looking for provider cache anomalies.
    if (event.status === 'error') event.failure = failureKind(failed)
    if (room.turn) event.run = alias('turn', room.turn)
    if (parts.length === 1 && event.ttftMs == null && result.ttftMs != null) event.ttftMs = result.ttftMs
    const { lastInsertRowid } = q.run(event.at, JSON.stringify(event))
    if (lastInsertRowid % 500 === 0)
      s.db.prepare('DELETE FROM usage_events WHERE seq <= ?').run(lastInsertRowid - 50000)
  }
}

// Summaries and task plans run outside the conversation queue. Include them
// in the same ledger without replacing the composer's latest reply stats.
export async function meteredTask(s, room, phase, member, ask, provider, prompt, model, signal, effort) {
  const meter = turnMeter({ via: provider, model })
  meter.prompt(prompt)
  let reply
  try {
    reply = await ask(provider, prompt, model, signal, undefined, false, effort, {
      meter,
      sandbox: 'read-only',
    })
    return reply
  } finally {
    recordTurn(s, room, meter, reply, member, { signal, failed: !reply?.trim(), phase, provider })
  }
}
