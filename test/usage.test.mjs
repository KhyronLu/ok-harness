import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'
import { importHistory, rememberLocal } from '../server/projects.mjs'
import { classify, dashboard, summarize, costOf } from '../server/usage-dashboard.mjs'
import { count, recordTurn, numbers } from '../server/usage-events.mjs'
import { codexWindows, quotaReader } from '../server/quotas.mjs'
import { powerTools, cliGenerations } from '../server/powertools.mjs'
import { contextFor } from '../server/context.mjs'
import { turnMeter, estimate } from '../server/usage.mjs'

const when = Date.now() - 1000000
function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-stats-')))
  const s = database(root),
    pt = powerTools(root)
  const path = (name, source = 'app') =>
    join(
      root,
      source === 'cli' ? 'antigravity-cli' : 'antigravity',
      'plugin_data',
      'agy-powertools',
      name + '.json',
    )
  const write = (name, obj, source = 'app') => {
    const file = path(name, source)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify(obj))
  }
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, s, pt, path, write, read: dashboard(s, { root, readLimits: async () => ({}) }) }
}
const item = (at, cached, input = 20000, custom = {}) => ({
  ...numbers({ input, cached, output: 600 }),
  at,
  model: 'Example',
  status: 'success',
  session: 'local-thread',
  channel: 'direct',
  phase: 'chat',
  ...custom,
})
test('cache detection compares the same source, session, account, model and reasoning level before filtering', () => {
  const good = item(when, 19000),
    miss = item(when + 41100, 0),
    recovered = item(when + 74000, 21000, 22400)
  const others = [
    { account: 'A1' },
    { session: 'other' },
    { effort: 'max' },
    { model: 'Example 2' },
    { channel: 'cli' },
    { provider: 'other' },
  ].map((override, i) => item(when + i * 10 + 1, 0, 20000, override))
  const events = classify([good, ...others, miss, recovered])
  assert.deepEqual(
    events.filter((e) => e.alert),
    [miss],
  )
  assert.equal(miss.alert, 'cleared')
  assert.equal(miss.previous.gap, 41100)
  assert.equal(miss.previous.hit, 95)
  assert.equal(miss.following.hit, 93.75)
  const one = summarize(events, { cache: 'alerts' })
  assert.equal(one.rows.length, 1)
  assert.equal(one.rows[0].hit, 0)
  assert.equal(one.totals.measured, 9)
  assert.equal(one.totals.cached, 40000)
  assert.equal(one.totals.cacheable, 182400)
})
test('missing telemetry, short or stale requests and compaction never masquerade as sudden cache misses', () => {
  const pair = (next, t = 1000) => classify([item(when, 19000), item(when + t, next)])[1]
  assert.equal(pair(null).hit, null)
  assert.equal(pair(0, 180001).alert, undefined)
  assert.equal(pair(2500).alert, 'dropped')
  const list = classify([
    item(when, 19000),
    item(when + 200, 0, 7200),
    item(when + 300, 0, 20000, { phase: 'compaction' }),
    item(when + 1000, 0),
  ])
  assert(!list.some((e) => e.alert))
  assert.equal(numbers({ input: 3, cached: 4 }).cached, null)
  assert.equal(numbers({ input: 100, estimatedInput: true, cached: 0 }).cached, null)
  assert.equal(count('21'), null)
  assert.equal(count(-10), null)
  assert.equal(costOf(item(when, null), [5, 0.1, 1]), null)
  assert.equal(costOf(item(when, 18000), [5, 0.1, 1]), 0.0124)
})
test('Codex cumulative messages deduplicate repeats and reconcile cache, input and output per generation', async (t) => {
  const { s, read } = setup(t)
  const room = s.create({ kind: 'chat', topic: 'private-title', members: ['codex'] })
  const m = turnMeter({ model: 'example-mini' })
  const first = {
    inputTokens: 10000,
    outputTokens: 100,
    cachedInputTokens: 5600,
    reasoningOutputTokens: 55,
    totalTokens: 10100,
  }
  const second = {
    inputTokens: 11000,
    outputTokens: 80,
    cachedInputTokens: 10000,
    reasoningOutputTokens: 4,
    totalTokens: 11080,
  }
  m.prompt('private-prompt')
  m.codexUsage({ total: first, last: first })
  m.codexUsage({ total: first, last: first })
  m.codexUsage({
    total: Object.fromEntries(Object.keys(second).map((k) => [k, first[k] + second[k]])),
    last: second,
  })
  const u = recordTurn(s, room, m, 'private-answer', 'codex')
  s.save({ ...room, usage: u })
  const data = await read('usageDashboard', { room: room.id })
  assert.equal(data.totals.input, 21000)
  assert.equal(data.totals.cached, 15600)
  assert.equal(data.totals.output, 180)
  assert.deepEqual(
    data.rows.map((e) => e.unit),
    ['request', 'request'],
  )
  assert(!JSON.stringify(data).includes('private-'))
  assert(!JSON.stringify(data).includes(room.id))
  const mismatch = turnMeter()
  mismatch.codexUsage({ total: { ...first, inputTokens: 20000 }, last: first })
  assert.equal(mismatch.requests().length, 0)
  assert.equal(mismatch.finish('ok').input, 20000)
})
test('turn estimates, aborted and failed calls, single old snapshot and cost overrides do not invent usage', async (t) => {
  const { s, read } = setup(t)
  const r = s.create({ kind: 'chat', members: ['dsh'], topic: 'test' })
  const legacy = {
    ...r,
    usage: {
      at: when,
      estimatedInput: true,
      estimatedOutput: true,
      model: 'example',
      input: 123,
      output: 200,
    },
  }
  s.save(legacy)
  assert.equal((await read('usageDashboard', {})).rows[0].channel, 'legacy')
  const m = turnMeter({ model: 'example' })
  m.prompt('sample')
  recordTurn(s, r, m, '', 'dsh', { failed: true })
  recordTurn(s, r, m, '', 'dsh', { failed: true, signal: AbortSignal.abort() })
  recordTurn(s, r, m, 'reply', 'dsh')
  m.report({ input: 10000, cached: 3000, output: 300, source: 'ACP' })
  recordTurn(s, r, m, 'reply', 'dsh')
  await read('usageRate', { model: 'example', rate: [1, 0.1, 2] })
  const data = await read('usageDashboard', {})
  assert.equal(data.totals.count, 4)
  assert.equal(data.totals.error, 1)
  assert.equal(data.totals.cancelled, 1)
  assert.equal(data.totals.priced, 1)
  assert.equal(data.totals.measured, 1)
  assert.equal(data.totals.cost, 0.0079)
  assert.equal(data.rows.at(-1).input, null)
  await assert.rejects(read('usageRate', { model: 'example', rate: [-1, 3, 4] }))
  await read('usageRate', { model: 'example', rate: null })
  assert.equal((await read('usageDashboard', {})).totals.priced, 0)
})

test('PowerTools reads allow-listed fields, deduplicates copied histories and keeps CLI, App and Harness separate', async (t) => {
  const { read, write, pt } = setup(t)
  const email = 'private-person@example.invalid'
  const event = {
    timestampMs: when,
    conversationId: 'private-session',
    id: 'private-request',
    model: 'Gemini 4 Neon (High)',
    status: 'success',
    inputTokens: 7000,
    cacheReadTokens: 93000,
    outputTokens: 2000,
    thinkingTokens: 500,
    projectName: 'private-folder',
    projectPath: 'private-full-path',
    error: '',
    retryErrors: ['private-exception'],
    responseModel: 'private@example.invalid',
  }
  write('usage-history-cache', [
    event,
    { ...event, conversationId: 'copy' },
    { ...event, id: 'next', timestampMs: when + 5000, inputTokens: 110000, cacheReadTokens: 0 },
    {
      ...event,
      id: 'fail',
      status: 'error',
      error: 'private-message',
      cacheReadTokens: null,
      timestampMs: when + 15000,
    },
  ])
  write('usage-history-cache', [{ ...event, id: 'cli', timestampMs: when + 12000 }], 'cli')
  write('account-timeline', [{ email, sinceMs: when - 100 }])
  write('quota-snapshots', {
    [email]: {
      observedAt: when,
      email,
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [{ window: '5h', remainingFraction: 0.7234, resetTimeMs: when + 7200000 }],
        },
      ],
    },
  })
  const data = await read('usageDashboard', { dataset: 'power', channel: 'app' })
  assert.equal(data.available.power, 4)
  assert.equal(data.totals.count, 3)
  assert.equal(data.totals.input, 217000)
  assert.equal(data.totals.measured, 2)
  assert.equal(data.totals.alerts, 1)
  assert.equal(data.rows[0].cached, null)
  assert.equal(data.rows[1].cached, 0)
  assert.equal(data.rows[1].hit, 0)
  assert.equal(data.totals.priced, 2)
  assert.equal(data.rows[2].account, 'A1')
  assert(!JSON.stringify(data).includes('private'))
  assert(!JSON.stringify(data).includes('@'))
  const a = await pt.accounts()
  assert.equal(a.snapshots[0].windows[0].remaining, 72.34)
  assert(!JSON.stringify(a).includes('@'))
  assert.equal((await read('usageDashboard', { dataset: 'power', channel: 'cli' })).totals.count, 1)
  assert.equal((await read('usageDashboard', { dataset: 'power', account: 'A1' })).totals.count, 4)
  assert.equal((await read('usageDashboard', { dataset: 'harness' })).totals.count, 0)
  write('usage-history-cache', [])
  assert.equal((await read('usageDashboard', { dataset: 'power' })).totals.count, 1)
})
test('PowerTools never follows symbolic links or reuses old records from malformed archives', async (t) => {
  const { root, write, path, pt } = setup(t)
  write('usage-history-cache', [
    { timestampMs: when, id: 'a', inputTokens: 20, cacheReadTokens: 0, outputTokens: 10 },
  ])
  assert.equal((await pt.usage()).events.length, 1)
  writeFileSync(path('usage-history-cache'), '{')
  assert.equal((await pt.usage()).events.length, 0)
  const dest = path('quota-snapshots')
  symlinkSync(join(root, 'data.sqlite'), dest)
  assert.equal((await pt.accounts()).issue, 'unreadable')
  assert.equal(await cliGenerations('../anything', root), undefined)
})
test('CLI protobuf accounting only reads a valid, specific generation table and treats a missing default field like PowerTools', async (t) => {
  const { root } = setup(t)
  const id = randomUUID(),
    dir = join(root, 'antigravity-cli', 'conversations')
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, id + '.db'))
  db.exec('CREATE TABLE gen_metadata(idx integer,data blob)')
  for (const [n, usage] of [
    [0, [16, 46, 24, 29, 40, 12, 72, 7]],
    [1, [16, 52, 24, 18]],
  ]) {
    db.prepare('INSERT INTO gen_metadata VALUES(?,?)').run(
      n,
      Buffer.from([10, usage.length + 2, 34, usage.length, ...usage]),
    )
  }
  db.close()
  const events = await cliGenerations(id, root)
  assert.deepEqual(
    events.map((e) => [e.input, e.cached, e.output]),
    [
      [58, 12, 29],
      [52, 0, 18],
    ],
  )
  const m = turnMeter()
  m.generations(events)
  assert.equal(m.finish('').input, 110)
  assert.equal(m.finish('').cached, 12)
  assert.equal(m.finish('').output, 47)
})
test('quota conversion uses only returned windows, converts Unix seconds and coalesces concurrent reads', async (t) => {
  const { pt } = setup(t)
  const data = {
    accountId: 'private',
    rateLimits: { primary: { usedPercent: 87 } },
    rateLimitsByLimitId: {
      a: {
        limitId: 'codex',
        primary: { windowDurationMins: 300, usedPercent: 25, resetsAt: 1800000000 },
        secondary: { windowDurationMins: 10080, usedPercent: 110 },
      },
      b: { limitName: 'Example', primary: { windowDurationMins: 60, usedPercent: null, resetAt: 0 } },
    },
  }
  let calls = 0
  const read = quotaReader(pt, async () => {
    calls++
    return data
  })
  const [q] = await Promise.all([read(), read(), read(true)])
  assert.equal(calls, 1)
  assert(!JSON.stringify(q).includes('private'))
  assert.deepEqual(
    q.codex.windows.map((w) => [w.window, w.remaining, w.reset]),
    [
      ['5h', 75, 1800000000000],
      ['weekly', 0, null],
      ['1h', null, null],
    ],
  )
  assert.deepEqual(
    codexWindows({ rateLimits: { primary: { usedPercent: 0 } } }).map((w) => w.remaining),
    [100],
  )
  assert.equal((await quotaReader(pt, () => Promise.reject(Error('private')))()).codex.issue, 'unavailable')
})
test('history controls bound selected context without altering the stored text or dropping the newest message', async (t) => {
  const { s, read } = setup(t)
  const r = s.create({ kind: 'chat', topic: 'test', members: ['codex'] })
  s.tx(() => {
    for (let i = 0; i < 50; i++) s.post(r, 'me', 'Line ' + i + ' priority and older constraints '.repeat(120))
  })
  const run = () => contextFor(s, r, Infinity, 'which constraints?', 200000, 'example')
  const earlier = estimate(run().text)
  await read('usagePreferences', { chat: 4000, group: 8000 })
  const h = run()
  assert.ok(earlier > 15000 && estimate(h.text) <= 4000)
  assert.match(h.text, /Line 49/)
  assert.equal(h.stats.limit, 4000)
  assert.equal(s.read(r.id).length, 50)
  await assert.rejects(read('usagePreferences', { chat: 300, group: 700 }))
})
test('monitoring, discovery and Codex approvals deny remote clients even with a valid session', async (t) => {
  const { root, s } = setup(t)
  const project = await rememberLocal(s, root)
  const threadId = randomUUID()
  const { id } = await importHistory(s, project, 'codex', threadId, async () => ({
    agent: 'codex',
    title: 'Test',
    native: { client: 'vscode' },
    messages: [{ author: 'me', body: 'Hello' }],
  }))
  const approval = { key: randomUUID(), turnId: randomUUID(), detail: 'private-command' }
  let probes = 0
  const app = web(s, resolve('dist'), {
    permissions: async () => {
      probes++
      return {}
    },
    load: async () => ({ agents: [], projects: [] }),
    readSnapshot: async () => assert.fail('No native call needed'),
    shared: {
      owns: (key) => key === threadId,
      pending: (key) => key === threadId,
      status: (key) => key === threadId ? { approval } : undefined,
      decide: () => assert.fail('Remote approval'),
    },
    measurements: {
      root,
      readLimits: async () => {
        probes++
        return {}
      },
    },
  })
  const previous = process.env.OKH_TAIL_HOST
  process.env.OKH_TAIL_HOST = 'ui.test.ts.net'
  await app.refresh()
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  t.after(() => {
    app.server.close()
    if (previous) process.env.OKH_TAIL_HOST = previous
    else delete process.env.OKH_TAIL_HOST
  })
  const port = app.server.address().port
  function post(op, remote = false, cookie = '', body = {}) {
    return new Promise((ok, fail) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/' + op,
          headers: {
            Host: remote ? process.env.OKH_TAIL_HOST : '127.0.0.1:' + port,
            Cookie: cookie,
            'Content-Type': 'application/json',
            'X-OKH': '1',
          },
        },
        (res) => {
          let data = ''
          res.setEncoding('utf8').on('data', (chunk) => { data += chunk })
          res.on('end', () =>
            ok({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0].split(';')[0], body: JSON.parse(data) }),
          )
        },
      )
      req.on('error', fail)
      req.end(JSON.stringify(body))
    })
  }
  assert.equal((await post('usageQuotas')).status, 401)
  assert.equal((await post('projectSync')).status, 401)
  assert.equal((await post('windowPermissions')).status, 401)
  const auth = await post('pair', true, '', { token: ticket(s) })
  assert.equal(auth.status, 200)
  const desktop = await post('pair', false, '', { token: ticket(s) })
  const local = await post('state', false, desktop.cookie, { id })
  assert.equal(local.status, 200)
  assert.deepEqual(local.body.selected.continuation.codex.approval, approval)
  assert(local.body.rooms.find((room) => room.id === id).awaitingApproval)
  const remote = await post('state', true, auth.cookie, { id })
  assert.equal(remote.status, 200)
  assert.equal(remote.body.canCheckPermissions, false)
  assert.equal(remote.body.selected.continuation, undefined)
  assert(!remote.body.rooms.find((room) => room.id === id).awaitingApproval)
  assert(!JSON.stringify(remote.body).includes(approval.key))
  assert(!JSON.stringify(remote.body).includes(approval.detail))
  const decision = { id, key: approval.key, turn: approval.turnId, allow: true }
  assert.equal((await post('codexApproval', false, '', decision)).status, 401)
  assert.equal((await post('codexApproval', true, auth.cookie, decision)).status, 403)
  for (const op of [
    'projectSync',
    'projectDirectory',
    'importHistory',
    'projectThreads',
    'windowPermissions',
    'agySidecar',
    'openTransfer',
    'saveTransfer',
    'windowAccess',
    'gemini',
    'officialLogin',
    'original',
    'continuation',
    'followHistory',
    'usageDashboard',
    'usageQuotas',
    'usageRate',
    'usagePreferences',
    'claudeCode',
    'memory',
    'plugins',
    'routines',
    'context',
    'library',
    'export',
    'backups',
    'approve',
  ])
    assert.equal((await post(op, true, auth.cookie)).status, 403)
  // Being named does not help either: nothing was moved, deleted or copied.
  assert.equal((await post('library', true, auth.cookie, { action: 'delete', ids: [id] })).status, 403)
  assert.equal((await post('backups', true, auth.cookie, { action: 'create' })).status, 403)
  assert.notEqual((await post('branch', true, auth.cookie, { id, seq: 1 })).status, 200)
  assert(s.room(id))
  assert.equal(probes, 0)
})
