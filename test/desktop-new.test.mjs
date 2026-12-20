import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { database, uid } from '../server/store.mjs'
import { rememberLocal, verifyProject } from '../server/projects.mjs'
import { desktopNew, observedModels } from '../server/desktop-new.mjs'

async function fixture(t, source, projectless = false) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'okh-receipt-')))
  const s = database(dir)
  t.after(() => {
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const p = await rememberLocal(s, dir)
  const engine = {
    project: (id) => (id === p.id ? p : undefined),
    select: (_, models) => models,
    reasoning: (_, model, effort) => effort,
  }
  const request = {
    source,
    key: uid(),
    project: projectless ? '' : p.id,
    body: '仅回测试标识',
    model: 'sample',
    effort: 'high',
  }
  const calls = [],
    rows = [{ path: dir, id: uid() }]
  const record = { agent: source, title: 'test', messages: [{ author: 'me', body: request.body }] }
  const ops = {
    list: async () => rows,
    history: async () => record,
    control: async (input) => {
      calls.push(input)
      return 'review'
    },
  }
  const start = desktopNew(s, engine, [source], ops)
  return { s, p, request, calls, rows, record, start, ops, engine }
}

for (const source of ['codex', 'antigravity']) {
  test(
    source + ' waits for one verified desktop receipt even after a delayed or repeated request',
    async (t) => {
      const { s, p, request, calls, rows, record, start } = await fixture(t, source)
      const poll = () => start({ ...request, checkOnly: true })
      await assert.rejects(poll(), /未开始/)
      await assert.rejects(start({ ...request, files: ['ignored'] }))
      assert.deepEqual(await start(request), { waiting: true, review: true })
      assert.deepEqual(calls[0], {
        command: 'new',
        agent: source,
        folder: p.path,
        text: request.body,
        choice: { model: 'sample', effort: 'high' },
      })
      assert.equal((await start(request)).waiting, true)
      await assert.rejects(start({ ...request, model: 'other' }), /已变化/)
      rows.push({ id: uid(), path: p.path + '-other' }, { id: uid(), path: p.path })
      record.client = 'cli'
      assert((await poll()).waiting)
      delete record.client
      record.messages[0].body = 'other'
      assert((await poll()).waiting)
      record.messages[0].body = request.body
      rows.push({ id: uid(), path: p.path })
      await assert.rejects(poll(), /多条/)
      assert.equal(s.rooms().length, 0)
      rows.pop()
      const { id } = await poll()
      assert.equal(s.room(id).origin.id, rows.at(-1).id)
      assert.equal(s.room(id).project, p.id)
      assert.equal((await start(request)).id, id)
      assert.equal(calls.length, 1)
      assert.equal(s.rooms().length, 1)
    },
  )
}
test('no project binds only the verified private directory, lost window acknowledgements never resend', async (t) => {
  const { s, p, request, rows, ops, engine } = await fixture(t, 'codex', true)
  let count = 0
  const start = desktopNew(s, engine, ['codex'], {
    ...ops,
    control: async () => {
      count++
      throw Error('lost')
    },
  })
  await assert.rejects(start(request), /lost/)
  rows.push({ id: uid(), path: p.path })
  const { id } = await start(request)
  assert.equal(count, 1)
  const key = s.room(id).project
  assert.match(key, /^unbound:/)
  assert.equal(await verifyProject(s, s.get('client-root:' + key).linked), p.path)
})

test('client-only models come from matching desktop history and keep separate strength choices', () => {
  const rooms = [
    { model: 'gemini-one', effort: 'medium' },
    { model: 'gemini-one', effort: 'medium' },
    { model: 'gemini-one', effort: 'high' },
    { model: 'gemini-two', client: 'cli' },
    { model: 'gemini-other', source: 'codex' },
    { model: 'invalid label' },
  ].map((data) => ({ origin: { source: 'antigravity', ...data } }))
  const result = observedModels(rooms, 'antigravity')
  assert.equal(result.length, 1)
  assert.equal(result[0].id, 'gemini-one')
  assert.deepEqual(
    result[0].efforts.map((o) => o.value),
    ['medium', 'high'],
  )
})
