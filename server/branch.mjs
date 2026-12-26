import { check, uid } from './store.mjs'

// A second conversation that shares the past of the first one up to a chosen
// message. Both go on separately. From a member's answer the copy ends with it;
// from a question of the user it ends just before, and the question comes back
// as a draft to rephrase.
export function branchRoom(s, r, seq) {
  const [at] = Number.isSafeInteger(seq) ? s.read(r.id, seq - 1, 1) : []
  check(at?.seq === seq, '找不到这条消息，请刷新', 404)
  const draft = at.author === 'me' ? at.body : undefined
  const last = draft == null ? seq : seq - 1
  const now = Date.now()
  const copy = {
    ...s.create({
      topic: r.topic.slice(0, 190) + ' · 分叉',
      members: r.members,
      kind: r.kind,
      host: r.host,
      limit: r.limit,
      project: r.project,
      models: { ...r.models },
      efforts: { ...r.efforts },
    }),
    ...(r.group && { group: true, botProviders: r.botProviders }),
    ...(r.contextSource && { contextSource: r.contextSource }),
    ...(r.contextLimit != null && { contextLimit: r.contextLimit }),
    created: r.created,
    branchOf: { id: r.id, topic: r.topic, seq },
  }
  // Old message numbers, and the ones their copies got.
  const moved = new Map()
  const past = s.db.prepare('SELECT seq,author,body,at,mentions FROM msgs WHERE room=? AND seq<=? ORDER BY seq')
  for (const m of past.all(r.id, last)) {
    const { seq: next } = s.append(copy.id, m.author, m.body, JSON.parse(m.mentions), m.at)
    moved.set(m.seq, next)
    const detail = s.get('detail:' + m.seq)
    // Undoing files stays with the conversation in which they were changed.
    if (detail) {
      const { undo, changes, ...rest } = detail
      if (rest.quotes) rest.quotes = rest.quotes.map(({ seq, ...q }) => (moved.has(seq) ? { ...q, seq: moved.get(seq) } : q))
      s.set('detail:' + next, rest)
      if (rest.hasActivity) s.set('activity:' + next, s.get('activity:' + m.seq))
    }
    const files = s.get('files:' + m.seq)
    if (files)
      s.set(
        'files:' + next,
        files.map((file) => {
          const id = uid()
          s.set('blob:' + id, { ...s.get('blob:' + file.id), id, room: copy.id, seq: next })
          const text = s.get('text:' + file.id)
          if (text) s.set('text:' + id, text)
          return { ...file, id }
        }),
      )
  }
  // The copy of the last message at or before an old position.
  const upTo = (old) => [...moved].findLast(([from]) => from <= old)?.[1] || 0
  copy.delivered = upTo(last)
  if (r.contextPins) copy.contextPins = r.contextPins.filter((n) => moved.has(n)).map((n) => moved.get(n))
  if (r.compaction && r.compaction.through <= last) copy.compaction = { ...r.compaction, through: upTo(r.compaction.through) }
  // Imported messages keep their own rules, but nothing follows the original.
  if (r.origin) copy.origin = { ...r.origin, detached: true, through: upTo(r.origin.through) }
  if (r.mixed) copy.mixed = true
  if (r.group) {
    const asked = past.all(r.id, last).findLast((m) => m.author === 'me')?.seq || 0
    copy.groupSpeakers = [...new Set(past.all(r.id, last).filter((m) => m.seq > asked).map((m) => m.author))]
  }
  s.set('room:' + copy.id, { ...copy, updated: now })
  return { id: copy.id, ...(draft != null && { draft }) }
}
