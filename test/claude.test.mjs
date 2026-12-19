import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  mkdirSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  authSummary,
  codeAgent,
  codeId,
  codeArgs,
  codeUsage,
  codeStream,
  codeLimit,
  codeWindows,
} from '../server/claude-code.mjs'
import { turnMeter } from '../server/usage.mjs'
import { dashboard, costOf } from '../server/usage-dashboard.mjs'
import { cleanEnv } from '../server/runtime.mjs'
import { engine } from '../server/engine.mjs'
import { database } from '../server/store.mjs'
import { recordTurn } from '../server/usage-events.mjs'

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-cc-test-')))
  const s = database(root)
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, s }
}
const sample = (n = 10) => ({
  input_tokens: 2,
  cache_read_input_tokens: 73,
  cache_creation_input_tokens: 25,
  output_tokens: n,
})
test('Claude Code login detection projects only a known auth method and credentials stay per provider', () => {
  const status = authSummary(
    JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      email: 'someone@example.invalid',
      accessToken: '<mock value>',
      configDirectory: '/private',
      orgId: 'account',
    }),
  )
  assert.deepEqual(status, { state: 'ready', method: 'claude.ai', label: 'claude.ai' })
  assert.equal(authSummary('not logged in').state, 'unavailable')
  assert.equal(authSummary('{"loggedIn":false}').state, 'signed-out')
  assert.equal(authSummary('{"loggedIn":true,"authMethod":"future"}').state, 'unavailable')
  const env = {
    ANTHROPIC_API_KEY: 'a',
    CLAUDE_CODE_OAUTH_TOKEN: 'b',
    ORCA_KEY: 'hidden',
    OPENAI_API_KEY: 'c',
    GITHUB_TOKEN: 'hidden',
    OKH_AUTH: 'hidden',
  }
  assert.deepEqual(cleanEnv(codeId, env), { ANTHROPIC_API_KEY: 'a', CLAUDE_CODE_OAUTH_TOKEN: 'b' })
  assert.deepEqual(cleanEnv('codex', env), { OPENAI_API_KEY: 'c' })
  assert.deepEqual(cleanEnv('dsh', env), {})
})
test('Claude Code launch has fixed permissions, no shell, no plugins, no resume and no project tools in groups', () => {
  const args = codeArgs('sonnet', 'medium', true)
  for (const f of [
    '--restricted',
    '--strict-mcp-config',
    '--safe-mode',
    '--no-session-persistence',
    '--disable-slash-commands',
  ])
    assert.ok(args.includes(f))
  assert.equal(args.at(-1), 'Read,Glob,Grep')
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk')
  const group = codeArgs('default', '', false)
  assert.ok(!group.includes('--model'))
  assert.equal(group.at(-1), '')
  assert.equal(group[group.indexOf('--max-turns') + 1], '1')
  assert.throws(() => codeArgs('--fork-session', '', false))
  assert.throws(() => codeArgs('haiku', 'max', true))
  assert.ok(codeAgent(false).disabled)
})
test('Claude stream totals include cache writes, use final deltas and drop tools and messages from telemetry', (t) => {
  const { s } = setup(t)
  const room = { id: 'demo', kind: 'chat', turn: 'x', members: [codeId] }
  const meter = turnMeter({ model: 'sonnet' })
  const parts = []
  const c = codeStream({ meter, delta: (v) => parts.push(v) })
  for (const id of ['secret-response-1', 'secret-response-2']) {
    const stream = (event) => c.push({ type: 'stream_event', event })
    stream({ type: 'message_start', message: { id, model: 'claude-sonnet', usage: sample(1) } })
    stream({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'sensitive' } })
    stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'visible' } })
    c.push({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id, name: 'Read', input: 'private' }] },
    })
    c.push({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'private' }] },
    })
    stream({ type: 'message_delta', usage: { output_tokens: 10 } })
    stream({ type: 'message_stop' })
  }
  const total = {
    input_tokens: 4,
    cache_read_input_tokens: 146,
    cache_creation_input_tokens: 50,
    output_tokens: 20,
  }
  c.push({ type: 'result', subtype: 'success', result: 'fine', usage: total })
  const reply = c.finish(true)
  assert.equal(reply, 'fine')
  assert.deepEqual(parts, ['visible', '', 'visible', ''])
  assert.deepEqual(
    meter.tools.timeline(true).steps.map((step) => step.type),
    ['note', 'tool', 'note', 'tool'],
  )
  assert.doesNotMatch(JSON.stringify(meter.tools.timeline(true)), /private|sensitive|secret-response/)
  const result = recordTurn(s, room, meter, reply, codeId)
  assert.equal(result.model, 'claude-sonnet')
  assert.deepEqual(
    [result.input, result.cached, result.written, result.output, result.used],
    [200, 146, 50, 20, 110],
  )
  assert.ok(
    result.tools.length === 2 && result.tools.every((e) => e.kind === 'read' && e.state === 'completed'),
  )
  const events = s.db.prepare('select body from usage_events').all()
  assert.doesNotMatch(JSON.stringify(events), /private|secret-response|sensitive|fine|visible/)
  assert.equal(events.length, 2)
  for (const x of events) {
    const ev = JSON.parse(x.body)
    assert.equal(ev.unit, 'request')
    assert.equal(ev.input, 100)
    assert.equal(ev.output, 10)
    assert.equal(ev.written, 25)
    assert.equal(ev.provider, 'Claude Code')
  }
  const m = turnMeter({ model: 'default' })
  const incomplete = codeStream({ meter: m })
  incomplete.push({ type: 'result', subtype: 'success', result: 'ok', usage: total })
  assert.equal(m.requests().length, 0)
  assert.equal(m.finish('').input, 200)
  assert.equal(codeUsage({ input_tokens: 1, output_tokens: 10 }).cached, undefined)
  assert.equal(codeUsage(null), null)
  const failed = codeStream({})
  failed.push({ type: 'result', result: 'raw diagnostic', subtype: 'error', is_error: true })
  assert.throws(
    () => failed.finish(true),
    (e) => e.status === 502 && !e.message.includes('diagnostic'),
  )
})
test('Claude subscription query is opt-in, rate limited, and filters all non-window fields', async (t) => {
  const { root, s } = setup(t)
  const reset = Date.now() + 3600000
  const a = {
    utilization: 23,
    utilization_precise: 23.6,
    resets_at: new Date(reset).toISOString(),
    account: 'secret',
  }
  const rows = codeWindows({
    rate_limits_available: true,
    rate_limits: {
      five_hour: a,
      seven_day: { ...a, utilization: 100, utilization_precise: 99.9 },
      seven_day_opus: null,
      account: 'private',
      extra_usage: { ...a },
      model_scoped: [
        { display_name: 'not-a-model', ...a },
        { display_name: 'Opus 5.5', ...a },
      ],
    },
  })
  assert.equal(rows.length, 3)
  assert.deepEqual(
    rows.map((r) => r.remaining),
    [76.4, 0, 76.4],
  )
  assert.equal(rows[0].reset, reset)
  assert.deepEqual(codeWindows({ rate_limits_available: false, rate_limits: { five_hour: a } }), [])
  assert.doesNotMatch(JSON.stringify(rows), /secret|private|not-a-model/)
  assert.equal(
    codeLimit({ status: 'allowed_warning', rateLimitType: 'five_hour', resetsAt: Math.floor(reset / 1000) })
      .remaining,
    null,
  )
  let calls = 0
  const read = dashboard(s, {
    root,
    readLimits: async () => ({}),
    readClaudeLimits: async () => {
      calls++
      return rows
    },
  })
  const limits = (claude) => read('usageQuotas', { force: true, claude })
  assert.equal((await limits(true)).claude, undefined)
  s.set('claude-method', 'claude.ai')
  await limits(false)
  assert.equal(calls, 0)
  await Promise.all([limits(true), limits(true)])
  assert.equal((await limits(true)).claude.windows.length, 3)
  assert.equal(calls, 1)
  s.set('claude-method', null)
  assert.equal((await limits(true)).claude, undefined)
})
test('Claude history counts repeated blocks and forks once and preserves the original nonempty usage', async (t) => {
  const { root, s } = setup(t)
  const folder = join(root, '.claude', 'projects', 'project')
  const id = randomUUID(),
    fork = randomUUID(),
    f = join(folder, id + '.jsonl'),
    sub = join(folder, id, 'subagents')
  const meta = join(
    root,
    'Library',
    'Application Support',
    'Claude',
    'claude-code-sessions',
    randomUUID(),
    randomUUID(),
  )
  mkdirSync(sub, { recursive: true })
  mkdirSync(meta, { recursive: true })
  writeFileSync(
    join(meta, 'local_' + randomUUID() + '.json'),
    JSON.stringify({ cliSessionId: id, email: 'someone@example.invalid' }),
  )
  const line = (req, usage = sample(), sessionId = id) =>
    JSON.stringify({
      timestamp: new Date(Date.now() - 5000).toISOString(),
      type: 'assistant',
      sessionId,
      requestId: req,
      message: {
        usage,
        model: 'claude-opus',
        id: 'opaque' + req,
        content: 'confidential',
        stop_reason: 'end_turn',
      },
    }) + '\n'
  writeFileSync(
    f,
    line('r1', sample(1)) + line('r1') + line('r2', { ...sample(), cache_read_input_tokens: 0 }),
  )
  const zero = {
    input_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 0,
  }
  writeFileSync(join(folder, fork + '.jsonl'), line('r1', zero, fork) + line('r3', zero, fork))
  writeFileSync(join(sub, 'agent-123.jsonl'), line('r4'))
  const outside = join(root, 'private.jsonl')
  writeFileSync(outside, line('forbidden'))
  symlinkSync(outside, join(folder, randomUUID() + '.jsonl'))
  const api = dashboard(s, { root })
  const read = () => api('usageDashboard', { dataset: 'claude', period: 'all' })
  const data = await read()
  assert.deepEqual(
    [
      data.totals.count,
      data.totals.zero,
      data.totals.measured,
      data.totals.input,
      data.totals.output,
      data.totals.written,
    ],
    [4, 1, 3, 227, 30, 75],
  )
  assert.equal(data.rows.filter((e) => e.channel === 'claudeDesktop').length, 2)
  assert.equal(data.rows.filter((e) => e.channel === 'subagent').length, 1)
  assert.equal(data.rows.filter((e) => e.hit == null).length, 1)
  assert.doesNotMatch(JSON.stringify(data), /confidential|opaque|private|someone|example\.invalid/)
  assert.ok(!JSON.stringify(data).includes(id))
  const e = data.rows.find((r) => r.cached === 73)
  assert.equal(costOf(e, [1, 2, 3]), null)
  assert.equal(costOf(e, [1, 2, 3, 4]), 278 / 1000000)
  appendFileSync(f, line('r5'))
  assert.equal((await read()).totals.count, 5)
  rmSync(f)
  assert.equal((await read()).totals.count, 3)
  assert.equal(s.db.prepare('select count(*) as n from usage_events').get().n, 0)
})
test('Claude Code is separate from Desktop and Orca and cannot be remotely driven or assigned an automatic meeting', async (t) => {
  const { s, root } = setup(t),
    calls = []
  const project = { id: 'project', path: root, name: 'sample', branch: 'main' }
  const e = engine(
    s,
    () => ({
      agents: [{ id: 'codex', model: 'demo', models: [{ id: 'demo' }] }],
      projects: [project],
      online: true,
    }),
    async (id, prompt, model, signal, delta, list, effort, options) => {
      calls.push({
        id,
        method: options.codeMethod,
        cwd: options.cwd,
        mode: options.sandbox,
        chat: options.chat,
      })
      return 'done'
    },
  )
  const chat = { kind: 'chat', topic: 'test', project: project.id, members: [codeId], body: 'hello' }
  const wait = async () => {
    for (let i = 0; i < 100 && e.running.size; i++) await delay(10)
    assert.equal(e.running.size, 0)
  }
  assert.throws(() => e.action('create', chat, { local: true }))
  s.set('claude-method', 'claude.ai')
  assert.throws(() => e.action('create', chat))
  assert.throws(() => e.action('create', { ...chat, kind: 'meeting', auto: true }, { local: true }))
  assert.throws(() =>
    e.action('create', { ...chat, access: 'danger-full-access', confirmFull: true }, { local: true }),
  )
  const { id } = e.action('create', chat, { local: true })
  await wait()
  assert.deepEqual(calls[0], { id: codeId, method: 'claude.ai', cwd: root, mode: 'read-only', chat: true })
  assert.equal(s.room(id).usage.via, 'Claude Code')
  assert.deepEqual(s.room(id).sessions, {})
  assert.throws(() => e.action('post', { id, body: 'remote' }))
  await assert.rejects(e.coordinate(id, 'plan', codeId))
  e.action('handoff', { id, member: 'codex', from: codeId }, { local: true })
  e.action('handoff', { id, member: codeId, from: 'codex' }, { local: true })
  const group = e.action(
    'create',
    { ...chat, kind: 'meeting', members: ['codex', codeId], group: true, discuss: true },
    { local: true },
  )
  await wait()
  assert.equal(calls.filter((x) => x.id === codeId).length, 3)
  // In a group linked to a project, Claude Code still gets no project tools;
  // other members may read the project, read-only, to check facts.
  assert.ok(calls.slice(1).every((x) => !x.chat && x.mode === 'read-only'))
  assert.ok(calls.slice(1).filter((x) => x.id === codeId).every((x) => !x.cwd))
  assert.ok(calls.slice(1).filter((x) => x.id === 'codex').every((x) => x.cwd === root))
  assert.throws(() => e.action('round', { id: group.id }))
  const manual = e.action(
    'create',
    { kind: 'meeting', members: [codeId, 'codex'], host: codeId, topic: 'plan' },
    { local: true },
  )
  await wait()
  assert.equal(calls.at(-2).id, codeId)
  assert.equal(calls.at(-2).method, 'claude.ai')
  assert.ok(!calls.at(-2).cwd && !calls.at(-2).chat)
  assert.equal(s.room(manual.id).round, 1)
  assert.throws(() => e.action('round', { id: manual.id }))
  e.action('round', { id: manual.id }, { local: true })
  await wait()
  assert.equal(s.room(manual.id).round, 2)
  assert.equal(calls.filter((x) => x.id === codeId).length, 5)
  s.set('claude-method', null)
  assert.throws(() => e.action('post', { id, body: 'disabled' }, { local: true }))
})
