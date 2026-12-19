// Some rich-text pastes escape an entire Markdown document. Only recognize
// the combined shape of forced breaks, escaped blocks and escaped inline
// syntax in imported Codex user messages. A single slash is not a signal.
function pastedMarkdown(text) {
  if (!text.includes('\\\n') && !text.includes('\\\r\n')) return text
  const lines = text.split(/\r?\n/)
  const forced = lines.filter((line) => /(?:^|[^\\])\\$/.test(line)).length
  if (
    forced < 2 ||
    forced < (lines.length - 1) * 0.8 ||
    !/^(?: |&#x20;)*(?:\\#{1,6}|\\[-+*]|\d+\\\.)[ \t]/m.test(text) ||
    !/(?:\\\*\\\*|\\\x60[^\n]*\\\x60)/.test(text)
  )
    return text
  let fence = ''
  return lines
    .map((raw, i) => {
      const line = i + 1 < lines.length ? raw.replace(/(^|[^\\])\\$/, '$1') : raw
      const plain = line.replace(/^(?:&#x20;|[ \t])+/g, (x) => x.replaceAll('&#x20;', ' '))
      const ticks = plain.replace(/\\\x60/g, '\x60')
      const delimiter = /^ {0,3}(\x60{3,}|~{3,})/.exec(ticks)?.[1]
      if (delimiter) {
        if (!fence) fence = delimiter
        else if (delimiter.startsWith(fence)) fence = ''
        return ticks
      }
      if (fence) return plain
      return ticks
        .replace(/^(\s*)\\(#{1,6}|[-+*])(?=\s)/, '$1$2')
        .replace(/^(\s*\d+)\\\.(?=\s)/, '$1.')
        .split(/(\x60+[^\x60]*\x60+)/)
        .map((part, j) => (j % 2 ? part : part.replace(/\\\*\\\*/g, '**').replace(/\\_\\_/g, '__')))
        .join('')
    })
    .join('\n')
}

// These anchors are pointers to a Codex selection. Keep literal examples in
// inline and fenced code, and avoid treating arbitrary Markdown as a marker.
function visible(text) {
  if (!text.includes(':codex-annotation')) return text
  const marker = /:codex-annotation\{index="\d+"(?: id="[0-9a-f-]{36}"?)?\}/gi
  let fence = ''
  return text
    .split('\n')
    .map((line) => {
      const f = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
      if (f) {
        if (!fence) fence = f
        else if (f.startsWith(fence)) fence = ''
        return line
      }
      if (fence) return line
      return line
        .split(/(\x60+[^\x60]*\x60+)/)
        .map((piece, i) => (i % 2 ? piece : piece.replace(marker, '')))
        .join('')
    })
    .join('\n')
    .trim()
}
// Never open a path from a transcript. An old reference is not a file upload.
const envelope =
  /^(?:# (?:Files (?:pasted|mentioned) by the user|Response annotations|In app browser):|<in-app-browser-context\b)/
export function importedPrompt(body) {
  if (!envelope.test(body)) return null
  const end = /^## My request:[ \t]*\r?$/m.exec(body)
  if (!end) return null
  const prefix = body.slice(0, end.index)
  const request = pastedMarkdown(visible(body.slice(end.index + end[0].length).trim()))
  const references = []
  for (const part of prefix.split(/^## /m).slice(1)) {
    const header = part.split(/\r?\n/)[0]
    const file = header.match(/^(.+?):\s*((?:\/|[A-Z]:[\\/]|~\/).+)$/i)
    if (!file) continue
    const name = file[2].split(/[\\/]/).at(-1)?.trim()
    const label = file[1].replace(/^"(.*)"$/, '$1').trim()
    if (name) references.push({ kind: 'file', name, excerpt: label === name ? '' : label.slice(0, 220) })
  }
  for (const match of prefix.matchAll(/<response-annotations[^>]*>([\s\S]*?)<\/response-annotations>/g)) {
    let selections
    try {
      selections = JSON.parse(match[1])
    } catch {
      return null
    }
    if (!Array.isArray(selections)) return null
    for (const item of selections) {
      if (typeof item?.text !== 'string') return null
      references.push({
        kind: 'quote',
        excerpt: visible(item.text),
        comment: typeof item.annotation === 'string' ? item.annotation : '',
      })
    }
  }
  if (
    (!request && !references.length) ||
    (prefix.includes('# Response annotations:') && !references.some((r) => r.kind === 'quote'))
  )
    return null
  return { body: request, references }
}
export function presentMessage(r, m) {
  if (r.origin?.source !== 'codex' || !r.origin.through || m.seq > r.origin.through) return m
  if (m.author !== 'me') return m.body.includes(':codex-annotation') ? { ...m, body: visible(m.body) } : m
  const result = importedPrompt(m.body)
  if (result) return { ...m, ...result }
  const body = pastedMarkdown(visible(m.body))
  return body === m.body ? m : { ...m, body }
}

export function referenceText(m) {
  const refs = (m.references || []).map((ref) =>
    ref.kind === 'file'
      ? '历史附件（仅引用）：' + ref.name + (ref.excerpt ? ' · ' + ref.excerpt : '')
      : '引用：' + ref.excerpt + (ref.comment ? '\n用户批注：' + ref.comment : ''),
  )
  return [...refs, m.body].filter(Boolean).join('\n\n')
}
