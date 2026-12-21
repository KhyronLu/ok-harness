import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, realpathSync, mkdirSync, rmSync, readdirSync, renameSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { database } from '../server/store.mjs'
import { identity, projectCatalog, verifyProject, importHistory } from '../server/projects.mjs'
import { web, ticket } from '../server/web.mjs'
import { migrate } from '../server/migration.mjs'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-upgrade-')))
  const s = database(join(root, 'data'))
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, s }
}
test('0.7.15 migration snapshots a WAL database, preserves all messages and moves legacy sessions to direct chat only once', async (t) => {
  const { root, s } = fixture(t)
  const rows = []
  for (const id of ['live', 'gone', 'replaced']) {
    const path = join(root, id)
    mkdirSync(path)
    rows.push({ linked: { id, path, name: id, repo: 'repo-' + id }, identity: await identity(path) })
  }
  const path = rows[0].linked.path
  renameSync(join(root, 'gone'), join(root, 'moved'))
  renameSync(join(root, 'replaced'), join(root, 'old'))
  mkdirSync(join(root, 'replaced'))
  s.set('last-projects', rows)
  s.set('disable-orca', true)
  const rooms = []
  for (let i = 0; i < 11; i++) {
    const r = s.create({
      kind: 'chat',
      topic: 'history ' + i,
      members: ['codex'],
      project: rows[i % 3].linked.id,
    })
    s.post(r, 'me', 'previous question ' + i)
    r.delivered = s.post(r, 'codex', 'previous answer ' + i).seq
    if (i === 0) r.sessions = { codex: 'old-id' }
    if (i === 1) r.origin = { source: 'orca', id: 'old-handle' }
    if (i === 2) r.orcaCursor = { session: 'old' }
    if (i === 3) r.previousSessions = ['old-handle']
    if (i === 4) r.origin = { source: 'codex', id: 'original', through: r.delivered }
    if (i === 5) r.orcaSessionId = 'session'
    if (i === 6) r.usage = { via: 'Orca' }
    rooms.push(s.save(r))
  }
  const { id } = rooms[0]
  s.set('orca-pending:' + id, { requestId: 'old-id' })
  s.set('task:T', {
    id: 'T',
    meetingId: id,
    kind: 'orca',
    title: 'archived',
    state: 'starting',
    result: 'saved',
  })
  s.set('run:' + id, { id: 'R', result: 'report' })
  s.db
    .prepare('INSERT INTO usage_events(at,body) VALUES(1,?)')
    .run(JSON.stringify({ channel: 'orca', input: 23 }))
  const messages = () => s.db.prepare('SELECT * FROM msgs ORDER BY seq').all()
  const before = messages()
  const file = await migrate(s)
  assert.equal(dirname(file), s.folder)
  assert.match(basename(file), /\d{4}-\d\d-\d\d-0\.7\.15-.*\.sqlite$/)
  const old = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(old.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(old.prepare('SELECT * FROM msgs ORDER BY seq').all(), before)
    assert.equal(JSON.parse(old.prepare("SELECT v FROM records WHERE k='last-projects'").get().v).length, 3)
    assert.equal(JSON.parse(old.prepare('SELECT v FROM records WHERE k=?').get('room:' + id).v).project, 'live')
  } finally {
    old.close()
  }
  const record = () => s.db.prepare('SELECT * FROM records ORDER BY k').all()
  const converted = record()
  assert.equal(await migrate(s), undefined)
  assert.deepEqual(record(), converted)
  assert.equal(readdirSync(s.folder).filter((x) => x.includes('0.7.15') && x.endsWith('.sqlite')).length, 1)
  assert.deepEqual(messages(), before)
  assert.equal(s.rooms().length, 11)
  assert(!converted.some(({ k }) => /^(orca-pending:|disable-orca|last-projects)/.test(k)))
  assert.deepEqual(JSON.parse(s.db.prepare('SELECT body FROM usage_events').get().body), {
    channel: 'history',
    input: 23,
  })
  const projects = await projectCatalog(s)
  assert.equal(projects.length, 3)
  assert.equal(projects.filter((p) => p.offline).length, 2)
  for (const p of projects.filter((p) => p.offline)) await assert.rejects(verifyProject(s, p), /离线/)
  for (const [i, r] of rooms.entries()) {
    const now = s.room(r.id)
    assert(now.project.startsWith('folder:'))
    assert.equal(projects.find((p) => p.id === now.project).path, rows[i % 3].linked.path)
    if ([0, 1, 2, 3, 5].includes(i)) assert(now.independent && !now.origin)
    assert(!now.sessions && !now.orcaSessionId && !now.orcaCursor && !now.previousSessions)
  }
  assert.deepEqual(s.room(rooms[4].id).origin, rooms[4].origin)
  assert.equal(s.room(rooms[6].id).usage.via, '历史渠道')
  await assert.rejects(importHistory(s, projects[0], 'orca', 'old-handle'))
  const calls = []
  const app = web(s, '.', {
    load: async () => ({
      agents: [{ id: 'codex', name: 'Codex', models: [{ id: 'c' }], model: 'c', installed: true }],
    }),
    ask: async (...args) => {
      calls.push(args)
      return 'direct reply'
    },
  })
  const e = app.engine
  await app.refresh()
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  t.after(() => app.server.close())
  let cookie = ''
  const call = (op, body) =>
    fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + op, {
      method: 'POST',
      headers: { cookie, 'X-OKH': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  cookie = (await call('pair', { token: ticket(s) })).headers.get('set-cookie').split(';')[0]
  e.recover()
  for (const k of ['run:' + id, 'task:T']) {
    assert.equal(s.get(k).kind, 'history')
    assert.equal(s.get(k).historyLabel, '历史任务（Orca）')
  }
  assert.equal(s.task('T').state, 'starting')
  assert.equal(s.task('T').result, 'saved')
  assert.equal(s.get('run:' + id).result, 'report')
  const { selected } = await (await call('state', { id })).json()
  assert.equal(selected.tasks[0].historyLabel, '历史任务（Orca）')
  assert.deepEqual(selected.historyRun, { label: '历史任务（Orca）', result: 'report' })
  assert.equal((await call('toggle', { taskId: 'T' })).status, 403)
  assert.equal((await call('thread', { taskId: 'T', body: 'change' })).status, 403)
  assert.equal(s.task('T').state, 'starting')
  assert.equal((await call('post', { id, body: 'continue' })).status, 200)
  for (let i = 0; i < 200 && e.running.size; i++) await delay(10)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'codex')
  assert.equal(calls[0].at(-1).cwd, path)
  assert.match(calls[0][1], /previous answer 0/)
  assert.deepEqual(
    s.read(id).map((x) => x.body),
    ['previous question 0', 'previous answer 0', 'continue', 'direct reply'],
  )
  assert.equal(
    JSON.parse(s.db.prepare('SELECT body FROM usage_events ORDER BY seq DESC').get().body).channel,
    'direct',
  )
  renameSync(join(root, 'moved'), join(root, 'gone'))
  const restored = await projectCatalog(s)
  assert.equal(restored.filter((p) => p.offline).length, 1)
  assert.equal(
    await verifyProject(
      s,
      restored.find((p) => p.name === 'gone'),
    ),
    join(root, 'gone'),
  )
  assert(restored.find((p) => p.name === 'replaced').offline)
})

test('an unavailable backup destination aborts before old settings or projects are changed', async (t) => {
  const { root, s } = fixture(t)
  s.set('disable-orca', true)
  s.set('last-projects', [])
  await assert.rejects(migrate({ ...s, folder: join(root, 'missing') }))
  assert.equal(s.get('disable-orca'), true)
  assert.deepEqual(s.get('last-projects'), [])
  assert(!s.get('migration:0.7.15'))
  assert(await migrate(s))
  assert(!s.get('disable-orca'))
})
