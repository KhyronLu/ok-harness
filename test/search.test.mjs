import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database } from '../server/store.mjs'
import { searchMessages } from '../server/search.mjs'
import { updates } from '../server/updates.mjs'

function store(t) {
  const root = mkdtempSync(join(tmpdir(), 'okh-search-'))
  const s = database(root)
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const chat = (topic, ...bodies) => {
    const r = s.create({ topic, members: ['codex'], kind: 'chat' })
    for (const [i, body] of bodies.entries()) s.post(s.room(r.id), i % 2 ? 'codex' : 'me', body)
    return r
  }
  return { s, chat }
}

test('messages are found by all words, newest first, with special characters taken literally', (t) => {
  const { s, chat } = store(t)
  const a = chat('缓存', '离线 Queue 怎么做', '先写 queue，再离线回放', '100% 可靠吗', 'a_b')
  const b = chat('别的', '离线地图')
  const find = (q) => searchMessages(s, q).items
  assert.deepEqual(find('离线').map((m) => m.room), [b.id, a.id, a.id])
  assert.deepEqual(find('queue 离线').map((m) => m.author), ['codex', 'me'])
  assert.equal(find('100%').length, 1)
  assert.equal(find('0%0').length, 0)
  assert.equal(find('a_b').length, 1)
  assert.equal(find('axb').length, 0)
  assert.deepEqual(find('  '), [])
  assert.deepEqual(find('离'), [])
  assert.deepEqual(find("离线' OR 1=1 --"), [])
})

test('one long conversation cannot fill the results, and side chats and deleted chats stay out', (t) => {
  const { s, chat } = store(t)
  const long = chat('长', ...Array.from({ length: 200 }, (_, i) => 'needle ' + i + ' ' + 'x'.repeat(300)))
  const side = chat('旁聊', 'needle in side')
  s.save({ ...s.room(side.id), sideOf: long.id })
  const gone = chat('删除', 'needle gone')
  s.db.prepare('DELETE FROM records WHERE k=?').run('room:' + gone.id)
  const { items } = searchMessages(s, 'needle')
  assert.deepEqual(items.map((m) => m.room), [long.id, long.id, long.id])
  assert.equal(items[0].hits, 200)
  assert(items[0].text.length < 130)
})

test('only visible messages count toward per-room hits and the result limit', (t) => {
  const { s, chat } = store(t)
  const main = chat('导入记录', 'needle in first message')
  for (let i = 0; i < 4; i++)
    s.post(s.room(main.id), 'me', '# Files mentioned by the user:\n\n## note: /needle/note.md\n\n## My request:\n只看正文')
  const last = s.post(s.room(main.id), 'me', 'needle in latest message')
  s.save({ ...s.room(main.id), origin: { source: 'codex', through: last.seq } })
  const { items } = searchMessages(s, 'needle')
  assert.deepEqual(items.map((m) => [m.text, m.hits]), [
    ['needle in latest message', 2],
    ['needle in first message', 2],
  ])
  const side = chat('侧聊', 'needle in side', 'another needle in side')
  s.save({ ...s.room(side.id), sideOf: main.id })
  assert.deepEqual(searchMessages(s, 'needle', 1).items, items.slice(0, 1))
})

test('a newer version is announced once a day at most, can be skipped and turned off', async (t) => {
  const { s } = store(t)
  const calls = []
  let tag = 'v0.9.0'
  const u = updates(s, {
    current: '0.8.2',
    auto: false,
    get: async (url, options) => {
      calls.push({ url, options })
      if (!tag) throw Error('offline')
      return { ok: true, json: async () => ({ tag_name: tag, html_url: 'https://evil.example/' }) }
    },
  })
  assert.equal(u.notice(), null)
  let v = await u.change({ check: true })
  assert.deepEqual(v.latest, { version: '0.9.0', url: 'https://github.com/KhyronLu/ok-harness/releases/tag/v0.9.0' })
  assert.equal(u.notice().version, '0.9.0')
  const { headers } = calls[0].options
  assert.deepEqual(Object.keys(headers).sort(), ['Accept', 'User-Agent'])
  assert.equal(headers['User-Agent'], 'ok-harness')
  await u.change({ skip: '0.9.0' })
  assert.equal(u.notice(), null)
  tag = 'v0.10.0'
  await u.change({ check: true })
  assert.equal(u.notice().version, '0.10.0')
  await u.change({ enabled: false })
  assert.equal(u.notice(), null)
  tag = ''
  v = await u.change({ check: true })
  assert.equal(v.failed, true)
  assert.equal(v.latest.version, '0.10.0')
  for (const bad of ['v1.0.0-beta', 'v1.0.0/../../x', '<b>', 'v0.8.2', 'v0.8.1']) {
    const other = store(t)
    const w = updates(other.s, { current: '0.8.2', auto: false, get: async () => ({ ok: true, json: async () => ({ tag_name: bad }) }) })
    await w.change({ check: true })
    assert.equal(w.notice(), null, bad)
  }
})
