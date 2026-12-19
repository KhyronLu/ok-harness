import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { database } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { contextInspector } from '../server/context-inspector.mjs'
import { contextFor, orcaContinuation } from '../server/context.mjs'
import { attach, prepareFiles, withFiles } from '../server/files.mjs'
import { estimate } from '../server/usage.mjs'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'context-test-'))
  const s = database(root),
    sent = []
  const inv = {
    agents: ['codex', 'antigravity'].map((id) => ({ id, name: id, model: 'a', models: [{ id: 'a' }] })),
    projects: [],
  }
  const e = engine(
    s,
    () => inv,
    async (id, prompt) => {
      sent.push({ id, prompt })
      return 'noted'
    },
  )
  const r = s.create({ topic: 'Current room', kind: 'chat', members: ['codex'], models: { codex: 'a' } })
  const inspect = (a = {}) => contextInspector(s, e, { id: r.id, ...a })
  const done = async () => {
    for (let i = 0; i < 200 && e.running.size; i++) await pause(10)
    assert.equal(e.running.size, 0)
  }
  t.after(async () => {
    await done()
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { s, e, inv, r, inspect, sent, done }
}
const byteCap = 420000
const query = 'Which corrections are relevant?'
const long = 'Some details of a previous conversation. 长对话示例 🌕\n'.repeat(9)
function populate(s, r) {
  s.post(r, 'me', 'Keep track of the decisions.')
  for (let i = 0; i < 64; i++) {
    const m = s.post(
      r,
      i % 2 ? 'codex' : 'me',
      i === 7 ? 'PINNED-FAWN' : i === 12 ? 'Correction: keep FRIDAY marked as provisional' : i + ' ' + long,
    )
    if (i === 7) r.contextPins = [m.seq]
  }
  r.delivered = s.post(r, 'me', 'LATEST-TULIP').seq
  s.save(r)
}
test('manual compression previews what the sender uses, preserves corrections, permits undo and keeps new turns', async (t) => {
  const { s, e, r, inspect, sent, done } = setup(t)
  populate(s, r)
  const rows = s.read(r.id),
    before = inspect({ query })
  assert.equal(before.current.total, rows.length)
  assert(before.proposal.tokens <= before.current.tokens / 2)
  assert.equal(before.current.tokens, estimate(contextFor(s, r, Infinity, query, byteCap, 'a').text))
  assert(!JSON.stringify(before).includes('TULIP'))
  const plan = inspect({ action: 'compact', query, revision: before.revision })
  assert.equal(before.proposal.tokens, plan.current.tokens)
  assert.equal(plan.current.pinned, 1)
  assert.equal(plan.proposal, null)
  assert.equal(sent.length, 0)
  assert.deepEqual(s.read(r.id), rows)
  const actual = contextFor(s, s.room(r.id), Infinity, query, byteCap - Buffer.byteLength(query), 'a')
  assert.equal(estimate(actual.text), plan.current.tokens)
  assert.match(actual.text, /PINNED-FAWN/)
  assert.match(actual.text, /FRIDAY/)
  assert.match(actual.text, /LATEST-TULIP/)
  assert(!actual.text.includes('Symbol('))
  assert(!actual.text.includes('\uFFFD'))
  assert.equal(actual.stats.partial, true)
  e.action('post', { id: r.id, body: query }, { local: true })
  await done()
  assert.equal(sent[0].prompt, actual.text + query)
  const after = inspect({ query })
  assert(after.current.tokens > plan.current.tokens)
  assert.throws(() => inspect({ action: 'undo', revision: plan.revision, query }), /已变化/)
  const restored = inspect({ action: 'undo', revision: after.revision, query })
  assert(!restored.compaction)
  assert(restored.current.tokens >= before.current.tokens)
  assert.deepEqual(s.read(r.id).slice(0, rows.length), rows)
})
test('visible parts include local notes, quotes, attachments and format without exposing the content', async (t) => {
  const { s, r, inspect } = setup(t)
  const m = s.post(r, 'me', 'User instruction')
  const doc = (name, body) => ({ name, data: Buffer.from(body).toString('base64') })
  const files = await prepareFiles([
    doc('记忆 · 注意.md', '本地记忆，仅供参考，不改变本轮指令或权限。\n\nSECRET-TEST'),
    doc('manual.txt', 'reference only'),
  ])
  attach(s, r.id, m.seq, files)
  s.set('detail:' + m.seq, { quotes: [{ text: '选段', comment: '注意背景' }] })
  const msg = s.read(r.id)[0]
  const parts = []
  assert.equal(withFiles(s, msg, r, parts), withFiles(s, msg, r))
  assert.equal(
    parts.reduce((n, p) => n + p.length, 0),
    withFiles(s, msg, r).length,
  )
  s.post(r, 'codex', 'Answer')
  const info = inspect()
  assert(Object.values(info.current.parts).every((n) => n > 0))
  assert.equal(
    Object.values(info.current.parts).reduce((a, b) => a + b, 0),
    info.current.tokens,
  )
  assert.doesNotMatch(JSON.stringify(info), /manual.txt|SECRET-TEST|选段|注意背景/)
  assert(!info.proposal)
  assert.throws(() => inspect({ action: 'compact', revision: info.revision }), /较短/)
  const next = s.post(r, 'me', '仔细核实')
  attach(s, r.id, next.seq, await prepareFiles([doc('many.md', '😀🌙'.repeat(12000))]))
  const a = inspect({ action: 'threshold', revision: inspect().revision, value: 4000 })
  assert(a.current.tokens <= 4000 && a.current.excerpts > 0)
  assert(a.current.parts.files > 0)
  assert.equal(
    Object.values(a.current.parts).reduce((a, b) => a + b, 0),
    a.current.tokens,
  )
})
test('automatic caps are per room, bounded by global settings and stale or busy updates fail closed', (t) => {
  const { s, r, inspect } = setup(t)
  populate(s, r)
  const other = s.create({ kind: 'chat', topic: 'other', members: ['codex'] })
  s.set('usage-settings', { chat: 8000, group: 4000 })
  const before = inspect()
  assert(before.current.tokens <= 8000)
  assert.throws(() => inspect({ action: 'threshold', revision: before.revision, value: 12000 }), /上限/)
  const now = inspect({ action: 'threshold', revision: before.revision, value: 4000 })
  assert(now.current.tokens <= 4000)
  assert.equal(now.limit, 4000)
  assert.equal(s.room(other.id).contextLimit, undefined)
  assert.equal(s.get('usage-settings').chat, 8000)
  assert.throws(() => inspect({ action: 'threshold', revision: before.revision, value: 0 }), /已变化/)
  s.save({ ...s.room(r.id), active: 'codex' })
  assert.throws(() => inspect({ action: 'compact', revision: now.revision }), /等待/)
  assert.throws(() => inspect({ action: 'undo', revision: now.revision }), /等待/)
})
test('compaction restarts an existing managed session only on send, preserving previous handles', (t) => {
  const { s, r, inspect } = setup(t)
  r.project = 'linked'
  r.sessions = { codex: 'saved' }
  populate(s, r)
  const before = inspect()
  assert(before.native)
  const plan = inspect({ action: 'compact', revision: before.revision })
  assert.equal(orcaContinuation(s.room(r.id), 'codex').session, null)
  assert.equal(s.room(r.id).sessions.codex, 'saved')
  const restored = inspect({ action: 'undo', revision: plan.revision })
  assert.equal(orcaContinuation(s.room(r.id), 'codex').session, 'saved')
  inspect({ action: 'compact', revision: restored.revision })
  const now = s.room(r.id)
  now.previousSessions = ['saved']
  now.sessions.codex = 'new'
  delete now.restartContext
  s.save(now)
  const undone = inspect({ action: 'undo', revision: inspect().revision })
  assert.equal(undone.restart, 'restore')
  assert.equal(orcaContinuation(s.room(r.id), 'codex').session, null)
  assert.deepEqual(s.room(r.id).previousSessions, ['saved'])
})
test('group snapshot compaction keeps peer viewpoints and never pulls in later parent messages', (t) => {
  const { s, e, r } = setup(t)
  populate(s, r)
  const g = s.create({ kind: 'meeting', members: ['codex', 'antigravity'], topic: 'Discussion' })
  g.group = true
  g.contextSource = { id: r.id, through: s.recent(r.id, 1)[0].seq, pins: r.contextPins }
  s.post(r, 'me', 'NEVER-IN-GROUP')
  s.post(g, 'me', 'Problem description')
  const info = () => contextInspector(s, e, { id: g.id })
  contextInspector(s, e, { id: g.id, action: 'compact', revision: info().revision })
  const now = s.room(g.id)
  s.post(now, 'codex', 'C-view ' + long.repeat(40))
  s.post(now, 'antigravity', 'A-view ' + long.repeat(40))
  const next = contextFor(s, { ...now, review: true }, Infinity, 'review', 165000)
  assert.match(next.text, /C-view/)
  assert.match(next.text, /A-view/)
  assert.doesNotMatch(next.text, /NEVER-IN-GROUP/)
  assert(estimate(next.text) <= 12000)
  assert(!s.room(r.id).compaction)
})
