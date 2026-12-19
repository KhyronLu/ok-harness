import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { resolveRequestSpeed } from '../vendor/agy-powertools/speed.mjs'
import { resolveEffectiveContextWindow } from '../vendor/agy-powertools/model-context.mjs'

// Only visible text is available on certain transports. This is not an
// invoice or a count of the provider's system instructions and tool calls.
export const estimate = (text) => countTokens(String(text || ''), { disallowedSpecial: new Set() })
const positive = (n) => (Number.isSafeInteger(n) && n > 0 ? n : undefined)
export function turnMeter({ model, via, now = Date.now, onUpdate = () => {} } = {}) {
  const raw = {}
  let begin = now(),
    first,
    last,
    notified = 0,
    size = 0
  function report(next) {
    for (const key of ['input', 'output', 'cached', 'reasoning', 'used', 'window'])
      if (Number.isSafeInteger(next[key]) && next[key] >= 0) raw[key] = next[key]
    if (next.source) raw.source = next.source
  }
  function snapshot(text, live = false) {
    const durationMs = Math.max(1, now() - begin)
    const output = positive(raw.output) || estimate(text)
    const input = positive(raw.input) || size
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
      model,
      via,
      used,
      input,
      output,
      live,
      estimatedInput: !positive(raw.input),
      estimatedOutput: !positive(raw.output),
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
    delta(text) {
      if (!text) return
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
