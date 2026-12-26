import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { closeRoom, database } from '../server/store.mjs'
import { keepDeleted, library } from '../server/library.mjs'
import { backups } from '../server/backup.mjs'
import { branchRoom } from '../server/branch.mjs'
import { exportMarkdown } from '../server/export.mjs'
import { attach, readFile } from '../server/files.mjs'
import { searchMessages } from '../server/search.mjs'
import { ticket, web } from '../server/web.mjs'

function store(t) {
  const root = mkdtempSync(join(tmpdir(), 'okh-library-'))
  const s = database(root)
  t.after(() => {
    try {
      s.db.close()
    } catch {}
    rmSync(root, { recursive: true, force: true })
  })
  const chat = (topic, ...bodies) => {
    const r = s.create({ topic, members: ['codex'], kind: 'chat' })
    for (const [i, body] of bodies.entries()) s.post(s.room(r.id), i % 2 ? 'codex' : 'me', body)
    return s.room(r.id)
  }
  return { s, root, chat }
}
const keys = (s) => s.db.prepare('SELECT k FROM records ORDER BY k').all().map((r) => r.k)

test('archiving keeps a conversation, its position and search results', (t) => {
  const { s, chat } = store(t)
  const lib = library(s)
  const a = chat('A', 'needle')
  lib.archive([a.id], true)
  const r = s.room(a.id)
  assert(r.archived)
  assert.equal(r.updated, a.updated)
  assert.equal(searchMessages(s, 'needle').items.length, 1)
  lib.archive([a.id], false)
  assert.equal(s.room(a.id).archived, undefined)
  assert.throws(() => lib.archive([], true), /选择对话/)
  assert.throws(() => lib.archive(["x' OR 1"], true), /选择对话/)
})

test('a deleted conversation disappears with its side chats, can come back, and leaves nothing once purged', async (t) => {
  const { s, root, chat } = store(t)
  const released = []
  let blocked = ''
  const lib = library(s, { busy: (r) => (r.topic === blocked ? '还没完成' : ''), released: (id) => released.push(id) })
  const a = chat('A', 'needle one', 'answer')
  const keep = chat('Keep', 'needle two')
  const side = chat('Side', 'needle side')
  s.set('room:' + side.id, { ...side, sideOf: a.id })
  const [first, reply] = s.read(a.id)
  attach(s, a.id, first.seq, [{ id: '11111111-1111-4111-8111-111111111111', name: 'n.txt', type: 'text/plain', size: 1, data: 'YQ==', text: 'a' }])
  s.set('detail:' + reply.seq, { tools: 1 })
  s.set('activity:' + reply.seq, [])
  s.set('session:' + a.id, { id: 'x' })
  s.set('undo:' + a.id, [])
  const task = s.makeTask({ title: 'T', spec: 'S', target: 'codex', meetingId: a.id })
  s.append(task.id, 'codex', 'task thread', [])
  s.once('me', 'post', 'k1', () => ({ seq: first.seq, body: 'needle one' }))
  mkdirSync(join(root, 'sessions', a.id), { recursive: true })

  blocked = 'Side'
  assert.throws(() => lib.trash([a.id]), /「Side」还没完成/)
  assert(s.room(a.id))
  blocked = ''
  assert.throws(() => lib.trash([side.id]), /主对话/)
  lib.trash([a.id])
  assert.deepEqual(released.sort(), [a.id, side.id].sort())
  assert.deepEqual(s.rooms().map((r) => r.id), [keep.id])
  assert.throws(() => s.room(a.id), /不存在/)
  assert.deepEqual(searchMessages(s, 'needle').items.map((m) => m.room), [keep.id])
  const [item] = lib.deleted()
  assert.deepEqual([item.id, item.topic, item.messages, item.sides], [a.id, 'A', 2, 1])

  lib.restore([a.id])
  assert.equal(s.read(a.id).length, 2)
  assert.equal(s.room(side.id).sideOf, a.id)
  assert.deepEqual(lib.deleted(), [])
  await assert.rejects(async () => lib.purge([a.id]), /先删除/)

  lib.trash([a.id])
  assert.equal(lib.sweep(Date.now() + keepDeleted - 60000), undefined)
  await lib.sweep(Date.now() + keepDeleted + 60000)
  assert.deepEqual(keys(s), ['room:' + keep.id])
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM msgs').get().n, 1)
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM receipts').get().n, 0)
  assert(!existsSync(join(root, 'sessions', a.id)))
  assert.throws(() => lib.restore([a.id]), /永久删除/)
})

test('a deleted copy of a client conversation stays away until the client continues it', (t) => {
  const { s, chat } = store(t)
  const lib = library(s)
  const mirror = (topic) => {
    const r = chat(topic, 'hi', 'hello')
    s.set('room:' + r.id, { ...r, project: 'p', origin: { source: 'codex', id: 'thread-1', through: r.delivered || 2 } })
    return r
  }
  const a = mirror('A')
  lib.trash([a.id])
  assert(lib.hidden('codex', 'thread-1', Date.now() - 1000))
  assert(!lib.hidden('codex', 'thread-1', Date.now() + 1000))
  assert(!lib.hidden('codex', 'thread-2', 0))
  // Opened again from the client: the old copy may come back, but beside it.
  const b = mirror('B')
  lib.reveal('codex', 'thread-1')
  assert(!lib.hidden('codex', 'thread-1', 0))
  lib.restore([a.id])
  assert.equal(s.room(a.id).origin.detached, true)
  assert.match(s.room(a.id).topic, /本地副本/)
  assert.equal(s.room(b.id).origin.detached, undefined)
})

test('history used by a group cannot be deleted from under it, and both come back together', (t) => {
  const { s, chat } = store(t)
  const lib = library(s)
  const a = chat('Source', 'hi')
  const g = s.create({ topic: 'Group', members: ['codex', 'antigravity'] })
  s.save({ ...s.room(g.id), group: true, contextSource: { id: a.id, topic: 'Source', through: 1 } })
  assert.throws(() => lib.trash([a.id]), /群聊「Group」/)
  lib.trash([a.id, g.id])
  lib.restore([g.id])
  assert.deepEqual(s.rooms().map((r) => r.topic).sort(), ['Group', 'Source'])
  assert.equal(s.room(g.id).contextSource.id, a.id)
})

test('a branch copies the past up to a message and leaves the original alone', (t) => {
  const { s, chat } = store(t)
  const r = chat('Plan', 'one', 'first answer', 'two', 'second answer')
  const [m1, a1, m2, a2] = s.read(r.id)
  attach(s, r.id, m1.seq, [{ id: '11111111-1111-4111-8111-111111111111', name: 'n.txt', type: 'text/plain', size: 1, data: 'YQ==', text: 'a' }])
  s.set('detail:' + m2.seq, { quotes: [{ text: 'first', comment: '', seq: a1.seq }] })
  s.set('detail:' + a1.seq, { undo: 'u1', changes: { count: 1 }, hasActivity: true, tools: 2 })
  s.set('activity:' + a1.seq, [{ kind: 'read' }])
  s.set('room:' + r.id, { ...s.room(r.id), contextPins: [a1.seq, a2.seq], compaction: { through: a2.seq, at: 1 }, origin: { source: 'codex', id: 't', through: a1.seq }, archived: 5, pin: true })
  const before = JSON.stringify([s.room(r.id), s.read(r.id)])

  const { id, draft } = branchRoom(s, s.room(r.id), a1.seq)
  assert.equal(draft, undefined)
  const b = s.room(id)
  const copied = s.read(id)
  assert.deepEqual(copied.map((m) => m.body), ['one', 'first answer'])
  assert.deepEqual([copied[0].at, copied[1].tools, copied[1].undo, copied[1].changes], [m1.at, 2, undefined, undefined])
  assert.deepEqual(s.get('activity:' + copied[1].seq), [{ kind: 'read' }])
  assert.equal(b.delivered, copied[1].seq)
  assert.deepEqual(b.contextPins, [copied[1].seq])
  assert.equal(b.compaction, undefined)
  assert.deepEqual([b.origin.detached, b.origin.through], [true, copied[1].seq])
  assert.deepEqual([b.archived, b.pin, b.topic], [undefined, false, 'Plan · 分叉'])
  assert.deepEqual(b.branchOf, { id: r.id, topic: 'Plan', seq: a1.seq })
  // The attachment is a separate copy, so deleting either side is safe.
  const file = copied[0].files[0]
  assert.notEqual(file.id, '11111111-1111-4111-8111-111111111111')
  assert.equal(readFile(s, id, file.id).data, 'YQ==')
  assert.throws(() => readFile(s, r.id, file.id), /附件/)

  // From a question: everything before it, and the question to rephrase.
  const again = branchRoom(s, s.room(r.id), m2.seq)
  assert.equal(again.draft, 'two')
  assert.deepEqual(s.read(again.id).map((m) => m.body), ['one', 'first answer'])
  const all = branchRoom(s, s.room(r.id), a2.seq)
  const last = s.read(all.id)
  assert.equal(last[2].quotes[0].seq, last[1].seq)
  assert.equal(s.room(all.id).compaction.through, last[3].seq)
  assert.equal(JSON.stringify([s.room(r.id), s.read(r.id)]), before)
  assert.throws(() => branchRoom(s, s.room(r.id), 99999), /找不到/)
})

test('a conversation is exported as Markdown with authors, quotes, attachments and minutes', (t) => {
  const { s, chat } = store(t)
  const r = chat('A/B: "plan"?', 'question', '```js\nlet x = 1\n```')
  const [q] = s.read(r.id)
  attach(s, r.id, q.seq, [{ id: '11111111-1111-4111-8111-111111111111', name: 'spec.pdf', type: 'application/pdf', size: 1, data: 'YQ==' }])
  s.set('detail:' + q.seq, { quotes: [{ text: 'line 1\nline 2', comment: 'why?' }] })
  s.tx(() => s.save(closeRoom(s.room(r.id), 'Decided')))
  const { name, text } = exportMarkdown(s, s.room(r.id), { name: (id) => ({ me: '你', codex: 'Codex' })[id], project: 'demo' })
  assert.equal(name, 'A B plan.md')
  assert.match(text, /^# A\/B: "plan"\?\n\n- 成员：Codex\n- 项目：demo\n/)
  assert.match(text, /## 你 · \d{4}-\d\d-\d\d \d\d:\d\d\n\n> line 1\n> line 2\n\nwhy\?\n\nquestion\n\n附件：spec\.pdf/)
  assert.match(text, /## Codex · .*\n\n```js\nlet x = 1\n```/)
  assert.match(text, /## 纪要\n\nDecided\n$/)
})

test('backups are daily, private, bounded, and only made when something changed', async (t) => {
  const { s, root, chat } = store(t)
  let clock = new Date(2026, 11, 1, 9).getTime()
  let free = Infinity
  const b = backups(s, { now: () => clock, free: async () => free })
  await b.daily()
  assert.deepEqual(await b.list(), [])
  chat('A', 'hi')
  s.set('auth:abc', { expires: 1 })
  s.set('access:grok', 'secret')
  await b.daily()
  await b.daily()
  const [one, ...rest] = await b.list()
  assert.equal(rest.length, 0)
  assert.deepEqual([one.file, one.kind, one.rooms, one.messages], ['data-2026-12-01-daily.sqlite', 'daily', 1, 1])
  assert.equal(statSync(join(b.dir, one.file)).mode & 0o777, 0o600)
  const db = new DatabaseSync(join(b.dir, one.file), { readOnly: true })
  assert.equal(db.prepare("SELECT count(*) AS n FROM records WHERE k GLOB 'auth:*' OR k GLOB 'access:*'").get().n, 0)
  db.close()
  // The next day without a new message needs no copy.
  clock += 86400000
  s.set('auth:abc', { expires: 2 })
  await b.daily()
  assert.equal((await b.list()).length, 1)
  for (let i = 0; i < 9; i++) {
    clock += 86400000
    chat('Day ' + i, 'hi')
    await b.daily()
  }
  assert.equal((await b.list()).length, 7)
  // A full disk is reported, and the note goes away with the next copy.
  clock += 86400000
  chat('Late', 'hi')
  free = 1000
  await b.daily()
  assert.match(b.issue().message, /空间不足/)
  free = Infinity
  await b.daily()
  assert.equal(b.issue(), null)
  assert.deepEqual(readdirSync(b.dir).filter((f) => !f.endsWith('.sqlite')), [])
  assert(root)
})

test('restoring a backup brings conversations back, keeps this Mac paired and can itself be undone', async (t) => {
  const { s, chat } = store(t)
  let clock = Date.now()
  const b = backups(s, { now: () => (clock += 1000) })
  const a = chat('Old', 'hi', 'hello')
  s.set('session:' + a.id, { id: 'old' })
  s.set('own-session:codex:1', true)
  const { file } = await b.make()
  chat('New', 'later')
  s.post(s.room(a.id), 'me', 'more')
  s.set('auth:abc', { expires: 9 })
  s.set('session:' + a.id, { id: 'newer' })
  s.set('own-session:codex:2', true)
  await assert.rejects(b.restore('../data.sqlite'), /选择一份备份/)
  await assert.rejects(b.restore('data-2020-01-01-daily.sqlite'), /已不在/)
  // Something started while the current state was being copied.
  await assert.rejects(b.restore(file, () => { throw Object.assign(new Error('busy'), { status: 409 }) }), /busy/)
  assert.equal(s.rooms().length, 2)
  await b.restore(file)
  assert.deepEqual(s.rooms().map((r) => r.topic), ['Old'])
  assert.equal(s.read(a.id).length, 2)
  assert.deepEqual(s.get('auth:abc'), { expires: 9 })
  assert.equal(s.get('session:' + a.id), null)
  assert(s.get('own-session:codex:1') && s.get('own-session:codex:2'))
  assert(s.get('data-stamp'))
  assert.equal(s.get('backup-info'), null)
  const before = (await b.list()).find((v) => v.kind === 'before')
  await b.restore(before.file)
  assert.deepEqual(s.rooms().map((r) => r.topic).sort(), ['New', 'Old'])
  assert.equal(s.read(a.id).length, 3)
  // A damaged copy changes nothing.
  writeFileSync(join(b.dir, 'data-2026-01-01-daily.sqlite'), 'not a database')
  assert((await b.list()).find((v) => v.damaged))
  await assert.rejects(b.restore('data-2026-01-01-daily.sqlite'), /损坏/)
  assert.equal(s.rooms().length, 2)
})

test('the page can delete and restore, but never while an answer is being written', async (t) => {
  const { s, root, chat } = store(t)
  let answer
  const app = web(s, root, {
    load: async () => ({ projects: [], agents: [{ id: 'codex', name: 'Codex', models: [{ id: 'm', label: 'M' }], model: 'm' }] }),
    ask: () => new Promise((ok) => (answer = ok)),
  })
  await app.refresh()
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  t.after(() => {
    app.server.close()
    app.server.closeAllConnections()
  })
  const base = 'http://127.0.0.1:' + app.server.address().port
  let cookie = ''
  const post = async (op, body = {}) => {
    const res = await fetch(base + '/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OKH': '1', Cookie: cookie },
      body: JSON.stringify(body),
    })
    cookie ||= res.headers.get('set-cookie')?.split(';')[0] || ''
    return { status: res.status, ...(await res.json()) }
  }
  await post('pair', { token: ticket(s) })
  const kept = chat('Kept', 'hello', 'hi')
  const { items } = await post('backups', { action: 'create' })
  assert.equal(items.length, 1)
  assert.equal(items[0].rooms, 1)
  const stamp = (await post('state')).stamp
  const busy = app.engine.action('create', { kind: 'chat', topic: 'Busy', members: ['codex'] }, { local: true }).id
  app.engine.action('post', { id: busy, body: 'go' }, { local: true })
  for (let i = 0; i < 100 && !answer; i++) await new Promise((ok) => setTimeout(ok, 10))
  assert.equal((await post('library', { action: 'delete', ids: [busy] })).status, 409)
  const file = items[0].file
  assert.equal((await post('backups', { action: 'restore', file, confirm: true })).status, 409)
  answer('done')
  for (let i = 0; i < 100 && app.engine.running.size; i++) await new Promise((ok) => setTimeout(ok, 10))
  assert.equal((await post('backups', { action: 'restore', file })).status, 403)
  assert.equal((await post('backups', { action: 'restore', file: '../data.sqlite', confirm: true })).status, 400)
  assert.equal((await post('library', { action: 'delete', ids: [kept.id] })).deleted.length, 1)
  assert.equal((await post('state')).rooms.length, 1)
  const restored = await post('backups', { action: 'restore', file, confirm: true })
  assert.deepEqual(restored.items.map((v) => v.kind).sort(), ['before', 'manual'])
  const state = await post('state', { id: kept.id })
  assert.deepEqual(state.rooms.map((r) => r.topic), ['Kept'])
  assert.equal(state.selected.messages.length, 2)
  assert.notEqual(state.stamp, stamp)
})
