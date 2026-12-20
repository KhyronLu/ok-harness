import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { database, uid } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { geminiDesktop, geminiId } from '../server/gemini.mjs'
import { protectedProject } from '../server/projects.mjs'

const first = { title: '如何保存草稿', anchor: 'a'.repeat(64) }
const next = { answer: '请保留副本。', anchor: 'b'.repeat(64) }
const local = { local: true }

function fixture(t, bridge) {
  const dir = mkdtempSync(join(tmpdir(), 'okh-gemini-'))
  const s = database(dir)
  const gemini = geminiDesktop(s, bridge)
  const inv = { agents: [], projects: [], gemini: true }
  const e = engine(s, () => inv, undefined, undefined, undefined, gemini)
  async function done() {
    for (let i = 0; i < 150 && e.running.size; i++) await delay(10)
    assert.equal(e.running.size, 0)
  }
  t.after(async () => {
    await done()
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const connect = (selection = first) => gemini.connect({ action: 'connect', ...selection })
  return { s, e, done, gemini, connect }
}

test('Gemini requires an explicit match and cannot be sent to remotely or via groups', async (t) => {
  let view = first
  const { s, e, gemini, connect } = fixture(t, async ({ action }) => {
    assert.equal(action, 'inspect')
    return view
  })
  const selected = await gemini.connect({ action: 'inspect' })
  assert.equal(s.rooms().length, 0)
  view = { ...first, anchor: next.anchor }
  await assert.rejects(connect(selected), /变化/)
  view = { ...first, title: '同一段回答的另一个对话' }
  await assert.rejects(connect(selected), /变化/)
  view = { ...first, temporary: true }
  await assert.rejects(connect(selected), /变化/)
  assert.equal(s.rooms().length, 0)
  view = { error: 'draft' }
  await assert.rejects(connect(), /草稿/)
  view = first
  const { id } = await connect()
  assert.equal((await connect()).id, id)
  assert.equal(s.rooms().length, 1)
  assert.throws(() => e.action('create', { kind: 'meeting', members: [geminiId] }, local), /连接已有/)
  assert.throws(() => e.action('invite', { id, member: geminiId }, local), /单聊/)
  assert.throws(() => e.action('post', { id, body: 'remote' }), /本机/)
  assert.throws(() => e.action('post', { id, body: 'file' }, { local: true, files: [{}] }), /文字/)
  assert.equal(s.read(id).length, 0)
})

test('Gemini uncertain send is only read on retry, even after helper restart', async (t) => {
  const calls = []
  let view = first
  const bridge = async (req, signal, onPost) => {
    if (req.action === 'inspect') return view
    calls.push(req)
    if (req.action === 'send') {
      onPost()
      return { error: 'target' }
    }
    view = { ...first, anchor: next.anchor }
    return next
  }
  const { s, e, done, connect } = fixture(t, bridge)
  const { id } = await connect()
  const post = { id, key: uid(), body: '要保留什么？', expectedMember: geminiId }
  e.action('post', post, local)
  await done()
  assert.match(s.room(id).error, /读取回复/)
  assert.equal(s.get('gemini-pending:' + id).text, post.body)
  assert.throws(() => e.action('post', { id, body: 'again' }, local), /上一条/)
  const restarted = engine(
    s,
    () => ({ agents: [], projects: [], gemini: true }),
    undefined,
    undefined,
    undefined,
    geminiDesktop(s, bridge),
  )
  restarted.action('resume', { id }, local)
  for (let i = 0; i < 150 && restarted.running.size; i++) await delay(10)
  assert.equal(restarted.running.size, 0)
  assert.deepEqual(
    calls.map((req) => req.action),
    ['send', 'read'],
  )
  assert.equal(calls[1].text, post.body)
  assert.equal(s.read(id).at(-1).body, next.answer)
  assert.equal(s.get('gemini-pending:' + id), null)
  assert.equal((await connect(view)).id, id)
  assert.equal(s.room(id).usage.via, 'Gemini')
  assert.equal(
    JSON.parse(s.db.prepare('SELECT body FROM usage_events ORDER BY seq DESC LIMIT 1').get().body).provider,
    'Gemini',
  )
})

test('Gemini draft errors are safe to retry, cancellation does not carry over old prompts', async (t) => {
  const calls = []
  const { s, e, done, connect } = fixture(t, async (req) => {
    if (req.action === 'inspect') return first
    calls.push(req)
    if (calls.length === 1) return { error: 'draft' }
    return next
  })
  const { id } = await connect()
  e.action('post', { id, body: '旧问题' }, local)
  await done()
  assert.match(s.room(id).error, /草稿/)
  assert.equal(s.get('gemini-pending:' + id), null)
  e.action('stop', { id }, local)
  await done()
  e.action('post', { id, body: '新问题' }, local)
  await done()
  assert.deepEqual(
    calls.map((req) => req.action),
    ['send', 'send'],
  )
  assert.equal(calls.at(-1).text, '新问题')
  assert.equal(s.read(id).at(-1).body, next.answer)
})

test('deferred macOS directories are limited to protected home paths', () => {
  const home = '/mock/example'
  for (const name of ['Documents', 'Desktop', 'Downloads']) {
    assert(protectedProject(join(home, name), home))
    assert(protectedProject(join(home, name, 'demo'), home))
    assert(!protectedProject(join(home, name + '2'), home))
    assert(!protectedProject(join('/mock/another', name), home))
  }
  assert(!protectedProject(undefined, home))
})
