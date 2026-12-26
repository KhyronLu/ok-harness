import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { backups } from '../server/backup.mjs'
import { attach, readFile } from '../server/files.mjs'
import { database } from '../server/store.mjs'

function setup(t, sameSecond = false) {
  const root = mkdtempSync(join(tmpdir(), 'okh backups #'))
  const s = database(root)
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  let time = new Date(2026, 11, 1, 9).getTime()
  const b = backups(s, { now: () => (time += sameSecond ? 0 : 1000) })
  const room = s.create({ topic: 'Test', members: ['codex'] })
  const post = (body) => s.post(room, 'me', body)
  const messages = () => s.read(room.id).map((m) => m.body)
  post('original')
  return { s, room, b, post, messages, tomorrow: () => (time += 86400000) }
}

test('daily copies catch same-length edits made by another connection, but ignore rolled back changes', async (t) => {
  const { s, room, b, tomorrow } = setup(t)
  const relay = database(s.folder)
  try {
    await b.daily()
    tomorrow()
    const key = 'room:' + room.id
    const old = relay.room(room.id)
    assert.throws(() => relay.tx(() => {
      relay.set(key, { ...old, topic: 'Fail' })
      throw new Error('cancel')
    }), /cancel/)
    relay.set(key, old)
    await b.daily()
    assert.equal((await b.list()).length, 1)
    relay.set(key, { ...old, topic: 'Next' })
    await b.daily()
    assert.equal((await b.list()).length, 2)
    relay.db.prepare('UPDATE msgs SET body=? WHERE room=?').run('modified', room.id)
    await b.daily()
    assert.equal((await b.list()).length, 2, 'at most one daily copy')
    tomorrow()
    await b.daily()
    const copies = await b.list()
    assert.equal(copies.length, 3)
    const db = new DatabaseSync(join(b.dir, copies[0].file), { readOnly: true })
    try {
      assert.equal(db.prepare('SELECT body FROM msgs').get().body, 'modified')
      assert.equal(db.prepare("SELECT 1 FROM records WHERE k GLOB 'backup-*' AND k!='backup-info'").get(), undefined)
      assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger'").get(), undefined)
    } finally {
      db.close()
    }
  } finally {
    relay.db.close()
  }
  assert.equal(s.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger'").get(), undefined)
})

test('user settings qualify for daily backup, while sign-ins, refreshes and version checks do not', async (t) => {
  const { s, b, tomorrow } = setup(t)
  await b.daily()
  tomorrow()
  s.set('auth:recent', { expires: 2 })
  s.set('last-members', { version: '1.0.1' })
  s.set('release', { version: '1.2.3', tried: 30 })
  await b.daily()
  assert.equal((await b.list()).length, 1)
  for (const [key, value] of [
    ['notify', false],
    ['usage-settings', { chat: 4000, group: 12000 }],
    ['usage-settings', { chat: 8000, group: 12000 }],
    ['release', { version: '1.2.3', tried: 30, off: true }],
  ]) {
    const n = (await b.list()).length
    s.set(key, value)
    await b.daily()
    assert.equal((await b.list()).length, n + 1, key)
    tomorrow()
    await b.daily()
    assert.equal((await b.list()).length, n + 1, 'no further edits')
  }
})

test('settings can be backed up before the first chat', async (t) => {
  const { s, b } = setup(t)
  s.db.exec('DELETE FROM msgs; DELETE FROM records')
  s.set('release', { version: '1.2.3', tried: 30 })
  await b.daily()
  assert.deepEqual(await b.list(), [])
  s.set('limit', 5)
  await b.daily()
  const [copy] = await b.list()
  assert.equal(copy?.messages, 0)
})

test('a clean marker survives restarts, and manual recovery clears a previous daily failure', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'okh-backup-reopen-'))
  let s = database(root)
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  let at = new Date(2026, 11, 1, 9).getTime()
  let free = Infinity
  const copies = () => backups(s, { now: () => at, free: async () => free })
  s.set('registered:one', { linked: { id: 'one' } })
  await copies().daily()
  s.db.close()
  s = database(root)
  const b = copies()
  at += 86400000
  await b.daily()
  assert.equal((await b.list()).length, 1)
  s.set('registered:one', { linked: { id: 'one', name: 'New' } })
  free = 0
  await b.daily()
  assert.match(b.issue().message, /空间不足/)
  free = Infinity
  await b.make()
  assert.equal(b.issue(), null)
  await b.daily()
  assert.equal((await b.list()).length, 2)
})

test('restoring a same-sized history marks it for the next daily copy', async (t) => {
  const { s, b, messages, tomorrow } = setup(t)
  const { file } = await b.make()
  s.db.exec("UPDATE msgs SET body='modified'")
  await b.restore(file)
  assert.deepEqual(messages(), ['original'])
  tomorrow()
  await b.daily()
  const copies = await b.list()
  assert.equal(copies[0].kind, 'daily')
  tomorrow()
  await b.daily()
  assert.equal((await b.list()).length, copies.length)
})

test('two saves or restores within one second keep separate, usable copies', async (t) => {
  const { b, post, messages } = setup(t, true)
  const first = await b.make()
  post('second')
  const second = await b.make()
  assert.notEqual(first.file, second.file)
  post('third')
  await b.restore(first.file)
  assert.deepEqual(messages(), ['original'])
  const before = (await b.list()).find((row) => row.kind === 'before')
  await b.restore(before.file)
  assert.deepEqual(messages(), ['original', 'second', 'third'])
  await b.restore(second.file)
  assert.deepEqual(messages(), ['original', 'second'])
})

test('making a safety copy at the retention limit never prunes the selected backup', async (t) => {
  const { s, room, b, post, messages } = setup(t)
  const { file } = await b.make()
  const id = '11111111-1111-4111-8111-111111111111'
  for (let n = 1; n <= 3; n++) {
    const m = post('later ' + n)
    if (n === 1) attach(s, room.id, m.seq, [{ id, name: 'test.txt', data: 'YQ==', text: 'a' }])
    await b.restore(file)
  }
  const before = async () => (await b.list()).filter((v) => v.kind === 'before')
  const selected = (await before()).at(-1)
  post('current')
  await b.restore(selected.file)
  assert.deepEqual(messages(), ['original', 'later 1'])
  assert.equal(readFile(s, room.id, id).data, 'YQ==')
  const copies = await before()
  assert.equal(copies.length, 3)
  assert(copies.every((v) => !v.damaged))
  await b.restore(copies[0].file)
  assert.deepEqual(messages(), ['original', 'current'])
})

test('a structurally intact SQLite copy with lost messages cannot replace current conversations', async (t) => {
  const { b, post, messages } = setup(t)
  const { file } = await b.make()
  post('current')
  const db = new DatabaseSync(join(b.dir, file))
  try {
    db.exec('DELETE FROM msgs')
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok')
  } finally {
    db.close()
  }
  await assert.rejects(b.restore(file), /没有通过检查/)
  assert.deepEqual(messages(), ['original', 'current'])
})

test('a copy removed while saving the current data is never recreated as an empty database', async (t) => {
  const { b, post, messages } = setup(t)
  const { file } = await b.make()
  const path = join(b.dir, file)
  post('current')
  await assert.rejects(b.restore(file, () => rmSync(path)))
  assert.deepEqual(messages(), ['original', 'current'])
  assert.equal(existsSync(path), false)
})

test('the restore transaction rolls back if the source loses messages after the initial check', async (t) => {
  const { s, b, post, messages } = setup(t)
  const { file } = await b.make()
  post('current')
  await assert.rejects(
    b.restore(file, () => {
      const db = new DatabaseSync(join(b.dir, file))
      try {
        db.exec('DELETE FROM msgs')
      } finally {
        db.close()
      }
    }),
    /没有通过检查/,
  )
  assert.deepEqual(messages(), ['original', 'current'])
  assert.equal(s.get('data-stamp'), null)
  assert(!s.db.prepare('PRAGMA database_list').all().some((v) => v.name === 'saved'))
})

test('the backup index uses on-disk filenames and sizes, and rejects newer versions', async (t) => {
  const { b, post, messages } = setup(t)
  const { file } = await b.make()
  post('current')
  const db = new DatabaseSync(join(b.dir, file))
  try {
    db.exec(`UPDATE records SET v=json_set(v, '$.version', '999.0.0', '$.file', 'other.sqlite', '$.bytes', 0)
      WHERE k='backup-info'`)
  } finally {
    db.close()
  }
  const [listed] = await b.list()
  assert.equal(listed.file, file)
  assert(listed.bytes > 0)
  await assert.rejects(b.restore(file), /更新的版本/)
  assert.deepEqual(messages(), ['original', 'current'])
})
