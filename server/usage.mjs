import { toolLog } from './tools.mjs'
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { resolveRequestSpeed } from '../vendor/agy-powertools/speed.mjs'
import { resolveEffectiveContextWindow } from '../vendor/agy-powertools/model-context.mjs'

// Only visible text is available on certain transports. This is not an
// invoice or a count of the provider's system instructions and tool calls.
export const estimate = (text) => countTokens(String(text || ''), { disallowedSpecial: new Set() })
const positive = (n) => (Number.isSafeInteger(n) && n > 0 ? n : undefined)
export function turnMeter({ model, via, now = Date.now, onUpdate = () => {} } = {}) {
  const raw = {}
  let details = [],
    previous = {},
    lastAt,
    incomplete = false
  let latest = ''
  const tools = toolLog(now, () => onUpdate(snapshot(latest, true)))
  let begin = now(),
    first,
    last,
    notified = 0,
    size = 0
  function report(next) {
    for (const key of ['input', 'output', 'cached', 'written', 'reasoning', 'used', 'window'])
      if (Number.isSafeInteger(next[key]) && next[key] >= 0) raw[key] = next[key]
    if (next.source) raw.source = next.source
  }
  function snapshot(text, live = false) {
    const durationMs = Math.max(1, now() - begin)
    const output = raw.output ?? estimate(text)
    const input = raw.input ?? size
    const used = positive(raw.used) || input + output
    const known = positive(raw.window)
    const { maxTokens, maxSource } = resolveEffectiveContextWindow({ runtimeObservedWindow: known, model })
    const speed = resolveRequestSpeed({
      outputTokens: output,
      durationMs,
      streamingMs: first !== undefined ? last - first : null,
    })
    return {
      ...raw,
      ...tools.read(!live),
      model,
      via,
      used,
      input,
      output,
      live,
      estimatedInput: raw.input == null,
      estimatedOutput: raw.output == null,
      estimatedUsed: !positive(raw.used),
      window: maxSource === 'runtime' ? maxTokens : undefined,
      ...speed,
      ttftMs: first !== undefined ? Math.max(0, first - begin) : null,
    }
  }
  return {
    start(selected) {
      begin = now()
      if (selected) model = selected
    },
    prompt(text) {
      size = estimate(text)
    },
    report,
    // The ephemeral Codex thread starts at zero. Notifications may repeat
    // the latest call. Trust the per-call view only when its deltas reconcile
    // with the thread totals. Never sum successive cumulative totals.
    codexUsage({ total, last, modelContextWindow }) {
      if (!total || !last) return
      const fields = {
        input: 'inputTokens',
        output: 'outputTokens',
        cached: 'cachedInputTokens',
        reasoning: 'reasoningOutputTokens',
      }
      const current = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, total[v]]))
      report({ ...current, source: 'Codex', used: last.totalTokens, window: modelContextWindow })
      if (incomplete || (current.input === previous.input && current.output === previous.output)) return
      const at = now(),
        durationMs = Math.max(1, at - (lastAt ?? begin))
      const event = { at, durationMs }
      for (const [key, field] of Object.entries(fields)) {
        const n = current[key]
        if (n == null && ['reasoning', 'cached'].includes(key)) continue
        const delta = n - (previous[key] ?? 0)
        if (!Number.isSafeInteger(delta) || delta < 0 || last[field] !== delta) {
          incomplete = true
          return
        }
        event[key] = delta
      }
      previous = current
      lastAt = at
      details.push({ ...event, ...resolveRequestSpeed({ outputTokens: event.output, durationMs }) })
    },
    claude(usage, events, actual) {
      if (actual) model = actual
      details = events
      const last = events.at(-1)
      report({ ...usage, source: 'Claude Code', used: last ? last.input + last.output : undefined })
    },
    generations(events) {
      if (!events?.length) return
      details = events
      const sum = (key) =>
        events.every((e) => Number.isSafeInteger(e[key])) ? events.reduce((n, e) => n + e[key], 0) : undefined
      report({
        source: 'Antigravity CLI',
        input: sum('input'),
        cached: sum('cached'),
        output: sum('output'),
        reasoning: sum('reasoning'),
      })
    },
    requests: () => (incomplete ? [] : details),
    tools,
    delta(text) {
      if (!text) return
      latest = text
      last = now()
      first ??= last
      if (last - notified >= 450) {
        onUpdate(snapshot(text, true))
        notified = last
      }
    },
    finish: (text) => snapshot(text),
  }
}
