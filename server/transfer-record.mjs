import { check, closeRoom, hash, line } from './store.mjs'

const clients = { antigravity: 'Antigravity', gemini: 'Gemini', grok: 'Grok Bot' }
const uuid = (v) => typeof v === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(v)

export function manualName(id) {
  const key = /^manual-(antigravity|gemini|grok)$/.exec(id)?.[1]
  if (key) return clients[key] + '（手动录入）'
}

function title(client, question) {
  const first = question.match(/^.*?(?:[。！？!?]|\.(?=\s|$)|$)/mu)[0]
  return clients[client] + ' · ' + Array.from(first).slice(0, 72).join('').trim()
}

// A user-provided transcript, never an instruction to contact the client.
// The room stays closed even while appending so it cannot queue an agent.
export function saveTransfer(s, { client, question, answer, key, room = '', through = 0 }) {
  check(typeof client === 'string' && Object.hasOwn(clients, client), '请选择支持手动接续的客户端')
  check(uuid(key), '保存编号无效，请重新打开手动接续')
  check(room === '' || uuid(room), '请选择手动接续的对话')
  check(room ? Number.isSafeInteger(through) && through > 0 : through === 0, '请核对手动接续的位置')
  question = line(question, 24000)
  answer = line(answer, 60000)
  const author = 'manual-' + client
  const intent = hash(JSON.stringify([client, room, through, question, answer]))
  const receipt = s.once('me', 'transfer', key.toLowerCase(), () => {
    let r
    if (room) {
      r = s.room(room)
      check(
        r.id === room && r.kind === 'chat' && r.state === 'closed' && r.transfer === client &&
          r.members?.length === 1 && r.members[0] === author && !r.group && !r.origin && !r.sideOf && !r.project,
        '只能追加到同一客户端的手动接续记录',
        409,
      )
      const latest = s.db.prepare('SELECT seq,author FROM msgs WHERE room=? ORDER BY seq DESC LIMIT 1').get(room)
      check(latest?.seq === through && latest.author === author, '对话已有变化，请刷新后核对最新一轮', 409)
      delete r.archived
    } else {
      r = s.create({ kind: 'chat', members: [author], topic: title(client, question) })
      r.transfer = client
    }
    s.append(r.id, 'me', question, [])
    r.delivered = s.append(r.id, author, answer, []).seq
    s.save(closeRoom(r, r.summary))
    // Keep only the ID and request digest. A receipt with a message seq
    // would be purged and a late retry could recreate a deleted chat.
    return { id: r.id, intent }
  })
  check(receipt.intent === intent, '这次保存的内容已经变化，请核对后再试', 409)
  s.room(receipt.id)
  return { id: receipt.id }
}
