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
  return { s, room, b, post, messages }
}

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
