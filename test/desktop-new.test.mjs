import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { database, hash, uid } from '../server/store.mjs'
import { rememberLocal, verifyProject } from '../server/projects.mjs'
import { desktopNew, observedModels } from '../server/desktop-new.mjs'
import { engine } from '../server/engine.mjs'

async function fixture(t, source, projectless = false) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'okh-receipt-')))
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

test('only an explicit, matching, one-time draft confirmation can submit after missing receipts', async (t) => {
  const { s, p, request, rows, ops, engine } = await fixture(t, 'codex', true)
  const calls = []
  const start = desktopNew(s, engine, ['codex'], {
    ...ops,
    control: async (input) => {
      calls.push(input)
      return 'sent'
    },
  })
  const key = 'client-new:' + hash(request.key)
  const poll = { ...request, checkOnly: true }
  const confirm = { ...poll, draftOnly: true }
  await assert.rejects(start(confirm), /未开始/)
  await start(request)
  await assert.rejects(start(confirm), /未重复发送/)
  s.set(key, { ...s.get(key), since: Date.now() - 13000 })
  assert.equal((await start(poll)).canSubmitDraft, true)
  await assert.rejects(start({ ...confirm, body: 'different' }), /已变化/)
  rows.push({ id: uid(), path: p.path, first: 'unrelated' })
  await assert.rejects(start(confirm), /未重复发送/)
  rows.pop()
  assert.equal(calls.length, 1)
  const results = await Promise.allSettled([start(confirm), start(confirm)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.deepEqual(calls[1], { ...calls[0], draftOnly: true })
  assert.equal((await start(poll)).canSubmitDraft, undefined)
  rows.push({ id: uid(), path: p.path })
  const { id } = await start(confirm)
  assert.equal(s.room(id).origin.id, rows.at(-1).id)
  assert.equal(calls.length, 2)
})

test('parallel new-chat requests cannot send twice while checking the initial index', async (t) => {
  const { request, calls, start } = await fixture(t, 'codex', true)
  await Promise.allSettled([start(request), start(request)])
  assert.equal(calls.length, 1)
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
  const models = observedModels(rooms, 'antigravity', true)
  assert.deepEqual(models[0].windowEfforts.map((o) => o.value), ['low', 'medium', 'high'])
  assert.equal(models[0].windowEfforts[0].unverified, true)
  const state = { get() {}, list: () => [] }
  const e = engine(state, () => ({ agents: [{ id: 'antigravity', models }] }), null, null, null, null)
  assert.equal(e.reasoning('antigravity', 'gemini-one', 'low', true), 'low')
  assert.throws(() => e.reasoning('antigravity', 'gemini-one', 'low'), /推理强度/)
  assert.throws(() => e.reasoning('antigravity', 'gemini-one', 'other', true), /推理强度/)
})

test('App Server creation binds only its returned thread, with no same-text scan or window recovery', async (t) => {
  const { s, p, engine, record, request } = await fixture(t, 'codex')
  const id = uid()
  let attempts = 0,
    readable = false
  const start = desktopNew(s, engine, ['codex'], {
    list: () => assert.fail('no recent-thread search'),
    control: () => assert.fail('no window control'),
    shared: {
      async submit({ cwd, choice, onCreated, text }) {
        assert.equal(cwd, p.path)
        assert.equal(text, request.body)
        assert.equal(choice.effort, request.effort)
        attempts++
        onCreated(id)
        return { outcome: 'sent' }
      },
    },
    async history(project, source, thread) {
      assert.equal(thread, id)
      return readable ? record : null
    },
  })
  assert((await start(request)).waiting)
  readable = true
  const result = await start({ ...request, checkOnly: true })
  assert.equal(s.room(result.id).origin.id, id)
  assert.deepEqual(await start(request), result)
  assert.equal(attempts, 1)
})
