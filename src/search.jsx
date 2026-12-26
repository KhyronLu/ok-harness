import React, { useEffect, useState } from 'react'
import { api, date, Button } from './common'

function Marked({ text, words }) {
  const parts = []
  let rest = text
  while (rest) {
    const lower = rest.toLowerCase()
    const [at, word] = words
      .map((w) => [lower.indexOf(w.toLowerCase()), w])
      .filter(([i]) => i >= 0)
      .sort((a, b) => a[0] - b[0] || b[1].length - a[1].length)[0] || [-1]
    if (at < 0) break
    parts.push(rest.slice(0, at), <mark key={parts.length}>{rest.slice(at, at + word.length)}</mark>)
    rest = rest.slice(at + word.length)
  }
  return [...parts, rest]
}
// Passages found inside messages, below the conversations whose titles match.
export function MessageResults({ query, agent, open }) {
  const [found, set] = useState(null)
  const text = query.trim()
  useEffect(() => {
    set(null)
    if (text.length < 2) return
    const request = new AbortController()
    const timer = setTimeout(
      () =>
        api('search', { query: text }, request.signal)
          .then((v) => set({ text, ...v }))
          .catch((err) => request.signal.aborted || set({ text, items: [], error: err.message })),
      220,
    )
    return () => {
      clearTimeout(timer)
      request.abort()
    }
  }, [text])
  if (text.length < 2) return null
  return (
    <section className="message-results" aria-label="聊天内容">
      <h4>聊天内容</h4>
      {!found && <small role="status">正在搜索…</small>}
      {found?.error && <small role="alert">{found.error}</small>}
      {found && !found.error && !found.items.length && <small>聊天内容里没有找到。还没打开过的客户端历史不在搜索范围内。</small>}
      {found?.items.map((m, i) => (
        <Button key={m.seq} className="message-result" title={m.topic} onClick={() => open(m.room, m.seq, found.words)}>
          <span className="cut">
            <b>{m.topic}</b>
            {m.hits > 3 && found.items.findIndex((x) => x.room === m.room) === i && <small> · 共 {m.hits} 处</small>}
          </span>
          <span className="passage">
            <Marked text={m.text} words={found.words} />
          </span>
          <small>
            {agent(m.author).name} · {date(m.at)}
          </small>
        </Button>
      ))}
    </section>
  )
}
