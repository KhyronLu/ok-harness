import { presentMessage } from './imported.mjs'

const escape = (text) => text.replace(/[\\%_]/g, '\\$&')
// Words in any order, case-insensitive for Latin letters. Newest first, at most
// three passages per conversation so one long chat cannot fill the list.
export function searchMessages(s, query, limit = 40) {
  const words = [...new Set(String(query || '').trim().slice(0, 200).split(/\s+/).filter(Boolean))].slice(0, 6)
  if (!words.length || words.join('').length < 2) return { items: [] }
  const rooms = new Map(s.rooms().filter((r) => !r.sideOf).map((r) => [r.id, r]))
  const rows = s.db
    .prepare(
      `SELECT * FROM (
         SELECT seq, room, author, at, body,
                ROW_NUMBER() OVER (PARTITION BY room ORDER BY seq DESC) AS place,
                COUNT(*) OVER (PARTITION BY room) AS hits
         FROM msgs WHERE EXISTS (SELECT 1 FROM records WHERE k='room:'||room)
           AND ${words.map(() => "body LIKE ? ESCAPE '\\'").join(' AND ')}
       ) WHERE place <= 3 ORDER BY seq DESC LIMIT ?`,
    )
    .all(...words.map((w) => '%' + escape(w) + '%'), limit * 2)
  const items = []
  for (const { place, hits, ...m } of rows) {
    const r = rooms.get(m.room)
    if (!r || items.length >= limit) continue
    const text = presentMessage(r, m).body.replace(/\s+/g, ' ')
    const lower = text.toLowerCase()
    const at = lower.indexOf(words[0].toLowerCase())
    // Hidden parts of an imported message are not shown, so they do not count.
    if (at < 0 || !words.every((w) => lower.includes(w.toLowerCase()))) continue
    const from = Math.max(0, at - 18)
    items.push({
      room: r.id,
      topic: r.topic,
      project: r.project,
      seq: m.seq,
      author: m.author,
      at: m.at,
      hits,
      text: (from ? '…' : '') + text.slice(from, from + 110) + (text.length > from + 110 ? '…' : ''),
    })
  }
  return { items, words }
}
