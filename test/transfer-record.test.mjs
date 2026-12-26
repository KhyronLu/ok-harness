import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database, uid } from '../server/store.mjs'
import { exportMarkdown } from '../server/export.mjs'
import { library } from '../server/library.mjs'
import { searchMessages } from '../server/search.mjs'
import { saveTransfer } from '../server/transfer-record.mjs'

function store(t) {
  const dir = mkdtempSync(join(tmpdir(), 'okh-transfer-'))
  const s = database(dir)
  t.after(() => {
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return s
}
const pair = (args = {}) => ({ key: uid(), client: 'gemini', question: '第一问？还有补充', answer: '第一次答复', ...args })

test('manual transfers are separate closed chats, searchable and exportable without a provider', (t) => {
  const s = store(t)
  for (const [client, name] of [['antigravity', 'Antigravity'], ['gemini', 'Gemini'], ['grok', 'Grok Bot']]) {
    const request = pair({ client, answer: '已完成 ' + client })
    const { id } = saveTransfer(s, request)
    const r = s.room(id)
    assert.equal(r.kind, 'chat')
    assert.equal(r.state, 'closed')
    assert.equal(r.transfer, client)
    assert.equal(r.topic, name + ' · 第一问？')
    assert.deepEqual(r.members, ['manual-' + client])
    assert.deepEqual(r.queue, [])
    assert.equal(r.active, null)
    assert.equal(r.origin, undefined)
    assert.throws(() => s.post(r, 'me', 'question'), { status: 409 })
    const messages = s.read(id)
    assert.deepEqual(messages.map((m) => [m.author, m.body]), [
      ['me', request.question],
      ['manual-' + client, request.answer],
    ])
    assert.equal(r.delivered, messages[1].seq)
    assert.equal(searchMessages(s, client).items[0].room, id)
    const { text } = exportMarkdown(s, r, { name: (id) => id === 'me' ? '你' : name })
    assert(text.includes(request.question) && text.includes(request.answer))
  }
  assert.equal(s.rooms().length, 3)
})

test('retries are idempotent across windows while a stale continuation is rejected', (t) => {
  const s = store(t)
  const first = pair()
  const result = saveTransfer(s, first)
  const room = result.id
  assert.deepEqual(Object.keys(result), ['id'])
  const through = s.read(room).at(-1).seq
  const next = pair({ room, through, question: '第二问', answer: '第二答' })
  library(s).archive([room], true)
  const other = database(s.folder)
  try {
    assert.deepEqual(saveTransfer(other, next), result)
    assert.deepEqual(saveTransfer(s, next), result)
    assert.deepEqual(saveTransfer(s, { ...first, key: first.key.toUpperCase() }), result)
    assert.throws(() => saveTransfer(s, { ...first, answer: 'changed' }), { status: 409 })
    assert.throws(() => saveTransfer(s, { ...next, key: uid() }), { status: 409 })
    const latest = s.read(room).at(-1).seq
    assert.throws(() => saveTransfer(s, pair({ room, through: latest, client: 'grok' })), { status: 409 })
    assert.equal(s.room(room).archived, undefined)
    assert.equal(s.room(room).state, 'closed')
    assert.deepEqual(s.read(room).map((m) => m.body), [first.question, first.answer, next.question, next.answer])
  } finally {
    other.db.close()
  }
})

test('deleted transcripts stay deleted even if a save request is retried after purge', async (t) => {
  const s = store(t)
  const lib = library(s)
  const first = pair()
  const { id } = saveTransfer(s, first)
  const next = pair({ room: id, through: s.read(id).at(-1).seq })
  lib.trash([id])
  assert.throws(() => saveTransfer(s, first), { status: 404 })
  assert.throws(() => saveTransfer(s, next), { status: 404 })
  lib.restore([id])
  assert.deepEqual(saveTransfer(s, first), { id })
  assert.equal(s.read(id).length, 2)
  lib.trash([id])
  await lib.purge([id])
  assert.throws(() => saveTransfer(s, first), { status: 404 })
  assert.throws(() => saveTransfer(s, next), { status: 404 })
  assert.equal(s.rooms().length, 0)
  assert.equal(s.read(id).length, 0)
  const receipt = s.db.prepare('SELECT v FROM receipts WHERE key=?').get(first.key)
  assert(!receipt.v.includes(first.question) && !receipt.v.includes(first.answer))
})

test('malformed transfers and appending to an ordinary chat make no changes', (t) => {
  const s = store(t)
  for (const bad of [
    { key: '' }, { key: uid() + '-' }, { client: 'codex' }, { client: 'constructor' }, { client: ['gemini'] },
    { question: ' ' }, { answer: '' }, { answer: 'a\0b' }, { question: 'q'.repeat(24001) },
    { answer: 'a'.repeat(60001) }, { room: null }, { room: uid() }, { through: 1 }, { room: uid(), through: '2' },
  ]) assert.throws(() => saveTransfer(s, pair(bad)), { status: 400 })
  assert.deepEqual(s.rooms(), [])
  const r = s.create({ kind: 'chat', topic: 'real', members: ['codex'] })
  const { seq } = s.post(r, 'me', 'pending')
  assert.throws(() => saveTransfer(s, pair({ room: r.id, through: seq })), { status: 409 })
  assert.equal(s.read(r.id).length, 1)
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM receipts').get().n, 0)
})

test('an interrupted pair rolls back both the room and receipt and can be retried', (t) => {
  const s = store(t)
  const request = pair()
  const interrupted = {
    ...s,
    append: (...args) => {
      if (args[1] !== 'me') throw new Error('write interrupted')
      return s.append(...args)
    },
  }
  assert.throws(() => saveTransfer(interrupted, request), /write interrupted/)
  assert.deepEqual(s.rooms(), [])
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM msgs').get().n, 0)
  const { id } = saveTransfer(s, request)
  assert.equal(s.read(id).length, 2)
})
