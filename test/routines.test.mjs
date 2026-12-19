import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database } from '../server/store.mjs'
import { nextRun, routines } from '../server/routines.mjs'

// Tests use an isolated store, a fake wall clock and inert model/usage stubs.
const friday = +new Date(2026, 0, 2, 10, 0)
const schedule = { time: '10:00', repeat: 'daily' }
test('local day, business day and weekly recurrence are strictly after the supplied time', () => {
  for (const [rule, days] of [
    [schedule, 1],
    [{ ...schedule, repeat: 'weekdays' }, 3],
    [{ ...schedule, repeat: 'weekly', weekday: 5 }, 7],
  ]) {
    assert.equal(nextRun(rule, friday - 1), friday)
    assert.equal(nextRun(rule, friday), +new Date(2026, 0, 2 + days, 10, 0))
  }
  for (const change of [
    { time: '24:00' },
    { repeat: 'weekly', weekday: 7 },
    { repeat: 'once' },
    { time: '0:02' },
  ])
    assert.throws(() => nextRun({ ...schedule, ...change }, friday))
})
const reminder = { action: 'save', type: 'reminder', name: 'Reminder', body: 'Local test', ...schedule }
const review = { ...reminder, type: 'review', project: 'a', model: 'demo' }
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'okh-rules-'))
  const folder = join(root, 'project')
  mkdirSync(folder)
  const s = database(root)
  let clock = friday - 1
  const calls = []
  const e = {
    project: (id) => (id === 'a' ? { path: folder } : null),
    roster: () => [{ id: 'codex', models: [{ id: 'demo' }] }],
    action: (type, options, auth) => {
      calls.push({ type, options, auth })
      return s.create(options)
    },
  }
  const controller = routines(
    s,
    e,
    async (op, args) => {
      assert.equal(op, 'usageDashboard')
      assert.deepEqual(args, { dataset: 'power', period: '24h' })
      return {
        totals: {
          count: 3,
          cached: 9,
          cacheable: 12,
          input: 12,
          output: 5,
          zero: 1,
          alerts: 1,
          estimated: false,
        },
        privateData: 'never persisted',
      }
    },
    { now: () => clock },
  )
  controller.start()
  const { change, tick, unread } = controller
  const first = async (action) => (await change(action || { action: 'list' })).items[0]
  const operate = (r, action, fields) => first({ item: r.id, rev: r.rev, action, ...fields })
  t.after(() => {
    controller.close()
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    tick,
    unread,
    calls,
    first,
    operate,
    s,
    folder,
    advance: (to) => {
      clock = to
    },
  }
}
test('no defaults, opt in, one delivery per slot, stale edits rejected, skip a long sleep', async (t) => {
  const { tick, unread, first, operate, advance, calls } = fixture(t)
  assert.equal(await first(), undefined)
  const off = await first(reminder)
  assert.equal(off.next, null)
  const on = await operate(off, 'toggle', { enabled: true })
  assert.equal(on.next, friday)
  await assert.rejects(operate(off, 'run'), /变化/)
  advance(friday + 90)
  await Promise.all([tick(), tick()])
  await tick()
  assert.equal(unread(), 1)
  const delivered = await first()
  assert.equal(delivered.log.length, 1)
  assert.equal(delivered.log[0].message, reminder.body)
  const seen = await operate(delivered, 'seen')
  assert.equal(unread(), 0)
  advance(seen.next + 11 * 60000)
  await tick()
  const missed = await first()
  assert.equal(missed.log[0].state, 'missed')
  assert.equal(missed.log.length, 2)
  assert.deepEqual(calls, [])
  await assert.rejects(operate(missed, 'remove'), /确认/)
  assert.equal(await operate(missed, 'remove', { confirm: true }), undefined)
})
test('usage reports store only totals and do not call a model', async (t) => {
  const { first, operate, calls } = fixture(t)
  const r = await first({ ...reminder, type: 'usage', source: 'power' })
  const out = await operate(r, 'run')
  assert.equal(out.log[0].state, 'completed')
  assert.equal(out.log[0].tokens, 17)
  assert(!JSON.stringify(out).includes('never persisted'))
  assert.equal(calls.length, 0)
})
test('review requires explicit consent, uses one read-only Codex room and verifies directory identity', async (t) => {
  const { first, operate, advance, tick, calls, folder, s } = fixture(t)
  await assert.rejects(first({ ...review, enabled: true }), /确认/)
  await assert.rejects(first({ ...review, model: 'retired' }), /模型/)
  const r = await first(review)
  await assert.rejects(operate(r, 'run'), /确认/)
  await assert.rejects(operate(r, 'toggle', { enabled: true }), /确认/)
  assert.equal(calls.length, 0)
  const approved = await operate(r, 'toggle', { enabled: true, confirm: true })
  advance(approved.next)
  await tick()
  assert.equal(calls.length, 1)
  const { type, options, auth } = calls[0]
  assert.equal(type, 'create')
  assert.deepEqual(auth, { local: true })
  assert.equal(options.access, 'read-only')
  assert.equal(options.project, 'a')
  assert.deepEqual(options.members, ['codex'])
  assert.deepEqual(options.models, { codex: 'demo' })
  const record = await first()
  const room = s.room(record.log[0].room)
  room.active = 'codex'
  s.save(room)
  await assert.rejects(operate(record, 'run', { confirm: true }), /仍在进行/)
  room.active = null
  room.usage = { input: 10 }
  s.save(room)
  assert.equal((await first()).log[0].state, 'completed')
  renameSync(folder, folder + '-old')
  mkdirSync(folder)
  advance(record.next)
  await tick()
  assert.equal((await first()).log[0].state, 'failed')
  assert.equal(calls.length, 1)
})
