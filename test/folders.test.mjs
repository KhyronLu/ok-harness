import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { database, hash } from '../server/store.mjs'
import { identity, localRecord, projectCatalog, projectKey, rememberLocal, sameFolder, verifyProject } from '../server/projects.mjs'
import { projectDiscovery } from '../server/discovery.mjs'
import { migrate } from '../server/migration.mjs'
import { routines } from '../server/routines.mjs'

// macOS numbers its disks again at every start and whenever one is connected,
// so a saved number can differ although nobody touched the folder.
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-folders-')))
  const s = database(join(root, 'data'))
  const path = join(root, 'work')
  mkdirSync(path)
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const replace = () => {
    renameSync(path, path + '-old')
    mkdirSync(path)
  }
  // What 0.8.2 and earlier saved: path, disk and folder number.
  const older = (id) => {
    const row = s.get('registered:' + id)
    s.set('registered:' + id, { ...row, identity: row.identity.slice(0, 3) })
  }
  const restart = (id) => {
    const row = s.get('registered:' + id)
    s.set('registered:' + id, { ...row, identity: row.identity.with(1, '1') })
  }
  return { root, s, path, replace, older, restart }
}
for (const saved of ['0.8.2', 'current'])
  test('a project saved by the ' + saved + ' version keeps working after a restart, a replaced folder does not', async (t) => {
    const { s, path, replace, older, restart } = fixture(t)
    const p = await rememberLocal(s, path)
    if (saved === '0.8.2') older(p.id)
    restart(p.id)
    const binding = projectKey(s, p)
    assert.equal(await verifyProject(s, p), path)
    assert.equal((await projectCatalog(s))[0].offline, undefined)
    assert.equal((await rememberLocal(s, path)).id, p.id)
    // A confirmed team plan and its worktree stay bound to the same project.
    assert.equal(projectKey(s, p), binding)
    restart(p.id)
    assert.equal(await verifyProject(s, p), path)
    replace()
    await assert.rejects(verifyProject(s, p), /被替换/)
    await assert.rejects(rememberLocal(s, path), /被替换/)
    assert.equal((await projectCatalog(s))[0].offline, true)
  })

test('a folder on another disk needs the same creation time', async (t) => {
  const { s, path } = fixture(t)
  const now = await identity(path)
  assert.equal(now.length, 4)
  const away = now.with(1, '7')
  assert(sameFolder(s, now, now))
  assert(sameFolder(s, now.with(1, '6'), away))
  assert(!sameFolder(s, now.with(1, '6').with(3, '5'), away))
  // Without a creation time only the disk with our own data is trusted.
  assert(!sameFolder(s, now.with(1, '6').slice(0, 3), away))
  assert(!sameFolder(s, now.with(1, '6').with(3, ''), away.with(3, '')))
  assert(sameFolder(s, now.with(1, '6').slice(0, 3), now))
  assert(!sameFolder(s, now.with(2, '1'), now))
  assert(!sameFolder(s, now.with(0, path + '-other'), now))
  assert(!sameFolder(s, null, now))
  assert(!sameFolder(s, now, null))
})

test('importing again after a restart does not skip a known project', async (t) => {
  const { s, path, replace, older, restart } = fixture(t)
  const p = await rememberLocal(s, path)
  older(p.id)
  restart(p.id)
  const inv = { projects: await projectCatalog(s) }
  const rows = [{ path, source: 'codex', id: 'one' }]
  const sync = projectDiscovery(s, () => inv, async () => ({ rows, unavailable: [] }), () => true)
  const { projects, skipped } = await sync.preview('a', true)
  assert.equal(skipped, 0)
  assert.equal(projects[0].existing, true)
  assert.deepEqual((await sync.apply('a', [projects[0].key], true)).failed, [])
  replace()
  assert.equal((await sync.preview('a', true)).skipped, 1)
})

test('the 0.7.15 upgrade after a restart keeps projects connected', async (t) => {
  const { s, path } = fixture(t)
  const stamp = (await identity(path)).slice(0, 3)
  const linked = { id: 'old', path, name: 'work', repo: 'old' }
  s.set('registered:old', { linked, identity: stamp.with(1, '1') })
  s.set('last-projects', [{ linked, identity: stamp.with(1, '2') }])
  s.set('disable-orca', true)
  assert(await migrate(s))
  const { id } = localRecord(path).linked
  assert.equal(s.get('registered:' + id).linked.offline, undefined)
  assert.equal(await verifyProject(s, s.get('registered:' + id).linked), path)
})

test('a scheduled check still runs after a restart, not in a replaced folder', async (t) => {
  const { s, path, replace, older, restart } = fixture(t)
  const p = await rememberLocal(s, path)
  const started = []
  const e = {
    project: (id) => (id === p.id ? p : null),
    roster: () => [{ id: 'codex', models: [{ id: 'demo' }] }],
    action: (_type, options) => {
      started.push(options.project)
      return s.create(options)
    },
  }
  const { change } = routines(s, e, async () => {})
  const item = { action: 'save', type: 'review', name: 'Check', body: 'Look', time: '10:00', repeat: 'daily' }
  await change({ ...item, project: p.id, model: 'demo' })
  const row = () => s.list('routine:')[0]
  const run = async () => {
    const r = row()
    await change({ action: 'run', item: r.id, rev: r.rev, confirm: true })
    return row().log[0].state
  }
  const done = () => {
    const room = s.room(row().log[0].room)
    s.save({ ...room, active: null, queue: [], usage: { input: 1 } })
  }
  assert.equal(await run(), 'running')
  done()
  // The key of 0.8.2 contained the disk number.
  const [real, , ino] = await identity(path)
  older(p.id)
  restart(p.id)
  s.set('routine:' + row().id, { ...row(), pathKey: hash(JSON.stringify([path, real, '1', ino])) })
  assert.equal(await run(), 'running')
  done()
  replace()
  assert.equal(await run(), 'failed')
  assert.deepEqual(started, [p.id, p.id])
  assert.notEqual(String(statSync(path, { bigint: true }).ino), ino)
})
