import { presentMessage } from './imported.mjs'

const escape = (text) => text.replace(/[\\%_]/g, '\\$&')
// Words in any order, case-insensitive for Latin letters. Newest first, at most
// three passages per conversation so one long chat cannot fill the list.
export function searchMessages(s, query, limit = 40) {
  const words = [...new Set(String(query || '').trim().slice(0, 200).split(/\s+/).filter(Boolean))].slice(0, 6)
  if (!words.length || words.join('').length < 2) return { items: [] }
  const rooms = new Map(s.rooms().filter((r) => !r.sideOf).map((r) => [r.id, r]))
  // Apply the caps after filtering. Otherwise matches inside hidden import
  // headers inflate the hit count and can push real passages off the list.
  const rows = s.db
    .prepare(
      `SELECT seq, room, author, at FROM msgs
       WHERE ${words.map(() => "body LIKE ? ESCAPE '\\'").join(' AND ')}
       ORDER BY seq DESC`,
    )
    .iterate(...words.map((w) => '%' + escape(w) + '%'))
  const read = s.db.prepare('SELECT body FROM msgs WHERE seq=?')
  const items = []
  const hits = new Map()
  const terms = words.map((w) => w.toLowerCase())
  for (const m of rows) {
    const r = rooms.get(m.room)
    if (!r || (items.length >= limit && !hits.has(r.id))) continue
    const count = (hits.get(r.id) || 0) + 1
    const show = count <= 3 && items.length < limit
    // Only materialize a full body for a snippet or when the import may
    // hide part of the text. A frequent word can match the entire archive.
    let body
    if (show || (r.origin?.source === 'codex' && m.seq <= r.origin.through)) {
      m.body = read.get(m.seq).body
      body = presentMessage(r, m).body
      if (body !== m.body) {
        const lower = body.toLowerCase()
        if (!terms.every((w) => lower.includes(w))) continue
      }
    }
    hits.set(r.id, count)
    if (!show) continue
    const text = body.replace(/\s+/g, ' ')
    const at = text.toLowerCase().indexOf(terms[0])
    const from = Math.max(0, at - 18)
    items.push({
      room: r.id,
      topic: r.topic,
      project: r.project,
      seq: m.seq,
      author: m.author,
      at: m.at,
      text: (from ? '…' : '') + text.slice(from, from + 110) + (text.length > from + 110 ? '…' : ''),
    })
  }
  for (const item of items) item.hits = hits.get(item.room)
  return { items, words }
}
