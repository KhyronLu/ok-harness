import { registerFixtures } from './fixtures.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, renameSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { database, stateOf } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { tool } from '../server/relay.mjs'
import { contextFor, historyFor } from '../server/context.mjs'
import { estimate } from '../server/usage.mjs'
import { projectHint, toolLog } from '../server/tools.mjs'
import { importedPrompt, presentMessage, referenceText } from '../server/imported.mjs'
import { projectCatalog, registerProject, rememberLocal, verifyProject } from '../server/projects.mjs'
function setup(t, ask = async () => 'ok', inspectChanges) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-discussion-')))
  const s = database(root)
  const inv = {
    agents: ['codex', 'antigravity', 'dsh', 'workbuddy'].map((id) => ({
      id,
      name: id,
      model: 'a',
      models: [{ id: 'a', efforts: [{ value: 'high' }] }, { id: 'b' }],
      provider: id === 'workbuddy' ? 'dsh' : undefined,
    })),
    projects: [],
  }
  const e = engine(s, () => inv, ask, undefined, inspectChanges)
  t.after(async () => {
    await done(e)
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { s, e, root, inv }
}
async function done(e) {
  for (let i = 0; i < 150 && e.running.size; i++) await delay(10)
  assert.equal(e.running.size, 0)
}
const params = {
  kind: 'meeting',
  group: true,
  members: ['codex', 'antigravity'],
  efforts: { codex: 'high' },
  models: { antigravity: 'b' },
}
test('no Bot group uses one snapshot, independent parallel calls, cross-review, mention and a summary', async (t) => {
  const calls = []
  const gates = []
  const { s, e } = setup(t, async (id, prompt, model, _signal, _delta, _list, level, options) => {
    if (prompt.startsWith('只做会议记录')) {
      assert.ok(options.meter)
      return '## Summary'
    }
    calls.push({ id, prompt, model, level, options })
    assert.equal(options.cwd, undefined)
    assert.equal(options.sandbox, 'read-only')
    if (calls.length <= 2) await new Promise((resolve) => gates.push(resolve))
    return '**Answer ' + id + '**'
  })
  const { id } = e.action('create', params)
  assert.equal(s.read(id).length, 0)
  assert.equal(calls.length, 0)
  e.action('post', { id, body: 'Design an editor' })
  assert.equal(gates.length, 2)
  try {
    assert.equal(calls[0].level, 'high')
    assert.equal(calls[1].model, 'b')
    assert.deepEqual(s.room(id).responding, params.members)
    for (const c of calls) {
      assert.match(c.prompt, /Design an editor/)
      assert.doesNotMatch(c.prompt, /Answer/)
    }
    assert.throws(() => e.action('post', { id, body: 'x' }), /本轮/)
    assert.throws(() => e.action('round', { id }))
    assert.throws(() => e.action('close', { id }))
    gates[1]()
    await delay(10)
    assert.deepEqual(s.room(id).responding, ['codex'])
  } finally {
    gates.forEach((f) => f())
  }
  await done(e)
  assert.equal(s.read(id).length, 3)
  e.action('round', { id })
  await done(e)
  for (const c of calls.slice(2)) {
    assert.match(c.prompt, /Answer codex/)
    assert.match(c.prompt, /Answer antigravity/)
    assert.match(c.prompt, /分歧/)
  }
  assert.equal(s.read(id).filter((m) => m.review).length, 2)
  const post = { id, body: '@Codex do you agree?', key: 'once' }
  e.action('post', post)
  e.action('post', post)
  await done(e)
  assert.equal(calls.length, 5)
  assert.equal(calls.at(-1).id, 'codex')
  assert.equal(s.read(id).at(-1).round, 3)
  e.action('close', { id })
  await delay(10)
  assert.equal(s.room(id).summary, '## Summary')
  const events = s.db
    .prepare('SELECT body FROM usage_events ORDER BY seq')
    .all()
    .map((r) => JSON.parse(r.body))
  assert.deepEqual(
    events.map((e) => e.phase),
    ['group', 'group', 'review', 'review', 'group', 'minutes'],
  )
  assert.ok(!JSON.stringify(events).includes('Design an editor'))
})
test('group refuses bots and auto-talk, blocks relay access and isolates denied members', async (t) => {
  const { s, e } = setup(t, async (id) => {
    if (id === 'dsh') throw Error('private provider error')
    return 'retained'
  })
  s.set('persona:local:sample', {
    id: 'local:sample',
    provider: 'codex',
    name: 'sample',
    persona: true,
    model: 'a',
  })
  s.set('access:grok', 'enabled')
  for (const member of ['codex', 'grok', 'claude', 'local:sample', 'bot:unknown'])
    assert.throws(() => e.action('create', { ...params, members: ['codex', member] }))
  assert.throws(() => e.action('create', { ...params, auto: true }))
  const { id } = e.action('create', { ...params, members: ['codex', 'workbuddy'], body: 'test', limit: 1 })
  await done(e)
  assert.equal(s.room(id).state, 'open')
  assert.ok(s.room(id).groupIssues.workbuddy)
  assert.doesNotMatch(JSON.stringify(s.room(id)), /private provider error/)
  assert.equal(s.read(id).at(-1).body, 'retained')
  assert.throws(() => e.action('round', { id }), /两位/)
  assert.throws(() => e.action('invite', { id, member: 'grok' }))
  assert.throws(() => tool(s, 'host', 'meeting_read', { meetingId: id }))
  assert.throws(() => tool(s, 'host', 'meeting_invite', { meetingId: id, member: 'grok' }))
  e.action('post', { id, body: '@codex continue' })
  await done(e)
  assert.equal(s.room(id).round, 2)
})
test('group stops discard late answers and recovery never resends a paid request', async (t) => {
  const { s, e } = setup(t, async () => {
    await delay(16)
    return 'late'
  })
  const { id } = e.action('create', { ...params, body: 'stop' })
  e.action('stop', { id })
  await done(e)
  assert.equal(s.read(id).length, 1)
  s.save({ ...s.room(id), responding: params.members, active: 'codex' })
  e.recover()
  assert.equal(s.room(id).active, null)
  assert.deepEqual(s.room(id).queue, [])
  assert.equal(s.room(id).interrupted, true)
  e.action('post', { id, body: '@antigravity new' })
  await done(e)
  assert.equal(s.read(id).length, 3)
})
test('file references, annotations and GFM preserve the original Codex record and literal examples', () => {
  const room = { origin: { source: 'codex', through: 10 } }
  const marker = ':codex-annotation{index="1" id="00000000-0000-0000-0000-000000000000"}'
  const md = '## 本轮\n\n**确认** \x60literal\x60'
  const original =
    '# Files pasted by the user:\r\n\r\n## "A: B...": /not-opened/demo folder/notes.txt\r\n## C.png: C:\\Demo\\C.png\r\nImage attachment: true\r\n\r\n## My request:\r\n' +
    md
  const m = { seq: 1, author: 'me', body: original }
  const visible = presentMessage(room, m)
  assert.equal(visible.body, md)
  assert.deepEqual(
    visible.references.map((r) => r.name),
    ['notes.txt', 'C.png'],
  )
  assert.doesNotMatch(JSON.stringify(visible), /not-opened/)
  assert.equal(m.body, original)
  assert.equal(presentMessage(room, { ...m, seq: 11 }).body, original)
  const quote =
    '# Response annotations:\n<response-annotations>' +
    JSON.stringify([{ text: 'prior' + marker, annotation: 'keep' }]) +
    '</response-annotations>\n## My request:\n'
  assert.match(referenceText(importedPrompt(quote)), /prior\n用户批注：keep/)
  assert.equal(
    importedPrompt(
      '# Response annotations:\n<response-annotations>unexpected</response-annotations>\n## My request:\nok',
    ),
    null,
  )
  assert.equal(importedPrompt('## My request:\nDo not alter'), null)
  const code = '\x60\x60\x60md\n' + marker + '\n\x60\x60\x60'
  assert.equal(
    presentMessage(room, { body: 'done' + marker + '\n' + code, author: 'codex', seq: 2 }).body,
    'done\n' + code,
  )
})

test('bounded recall keeps remote facts and neighbors, prioritizes pins, honors runtime window and UTF-8', (t) => {
  const { s } = setup(t)
  const room = s.create({ topic: 'test', kind: 'chat', members: ['codex'] })
  const append = (who, text) => s.append(room.id, who, text, []).seq
  s.tx(() => {
    for (let i = 0; i < 420; i++) {
      const text =
        i === 40
          ? 'How many documents were exported in migration owl_archives?'
          : i === 41
            ? 'Verified receipt: 47 files.'
            : i === 190
              ? 'Always preserve Ω sample #92.'
              : 'ordinary '.repeat(24) + i
      const n = append(i % 2 ? 'codex' : 'me', text)
      if (i === 190) room.contextPins = [n]
    }
  })
  const q = 'Find the verification of owl_archives migration'
  const next = append('me', q)
  const c = contextFor(s, room, next, q, 11500, 'a')
  assert(c.stats.retrieved >= 2 && c.stats.included < 420)
  assert(c.text.includes('47 files') && c.text.includes('419') && c.text.includes('sample #92'))
  assert(!c.text.includes(q))
  room.usage = { model: 'a', window: 1500 }
  const small = contextFor(s, room, next, q, 55000, 'a')
  assert(estimate(small.text) + estimate(q) <= 1125)
  assert(contextFor(s, room, next, q, 55000, 'b').text.length > small.text.length)
  const needle = 'PRESERVE_ME'
  const huge = '🟢"\n'.repeat(700) + needle + '尾部'.repeat(1300)
  const hugeSeq = append('me', huge)
  room.contextPins = [hugeSeq]
  const h = historyFor(s, room, Infinity, 11800, needle)
  assert(h.text.includes(needle))
  assert(!h.text.includes('�'))
  assert(h.text.isWellFormed())
  for (const n of [0, 25, 489, 5143, 10023]) {
    const hist = historyFor(s, room, Infinity, n, needle)
    assert(Buffer.byteLength(hist.text) <= n)
    if (hist.text)
      assert.equal(
        JSON.parse(hist.text.slice(hist.text.indexOf('['), hist.text.lastIndexOf(']') + 1)).length,
        hist.included,
      )
  }
  assert.equal(s.read(room.id).length, 422)
})
test('local projects work and replaced directories cannot inherit access', async (t) => {
  const { s, root, inv, e } = setup(t)
  const path = await registerProject({ mode: 'create', path: root, name: 'offline' }, null)
  const linked = await rememberLocal(s, path)
  inv.projects = await projectCatalog(s)
  assert.equal(inv.projects[0].id, linked.id)
  const { id } = e.action(
    'create',
    { project: linked.id, kind: 'chat', topic: 'test', members: ['codex'], body: 'hello' },
    { local: true },
  )
  await done(e)
  assert.equal(s.read(id).at(-1).body, 'ok')
  assert.throws(() => e.action('post', { id, body: 'remote' }), /本机/)
  const cached = await projectCatalog(s)
  assert.equal(cached.length, 1)
  renameSync(path, path + '-old')
  mkdirSync(path)
  const deferred = await projectCatalog(s, () => true)
  assert.equal(deferred[0].id, cached[0].id)
  assert.equal(cached[0].branch, 'main')
  await assert.rejects(verifyProject(s, deferred[0]), /已移动|替换/)
  await assert.rejects(verifyProject(s, linked), /已移动|替换/)
  assert.equal((await projectCatalog(s))[0].offline, true)
  e.action('post', { id, body: 'new' }, { local: true })
  await done(e)
  assert.match(s.room(id).error, /被替换/)
})
test('AGY filename hint is bounded and excludes hidden/private/symlink paths', async (t) => {
  const { root } = setup(t)
  const path = join(root, 'example')
  mkdirSync(path)
  for (const name of [
    '.env.json',
    'api-token.txt',
    'secret.json',
    'private_key.py',
    'notes.md',
    'source.swift',
    'screen.png',
    'auth.json',
    'credentials.csv',
  ])
    writeFileSync(join(path, name), 'sensitive contents')
  symlinkSync(root, join(path, 'link'), 'dir')
  symlinkSync(join(path, 'secret.json'), join(path, 'linked.md'))
  assert.equal(await projectHint(path, 'hi'), '')
  const hint = await projectHint(path, 'read project files')
  assert.match(hint, /source.swift/)
  assert.match(hint, /notes.md/)
  assert.doesNotMatch(hint, /token|key|secret|env|auth|credential|link|png|sensitive|sqlite/i)
})
test('tool logs persist only status, timing and kind, including denied requests', async (t) => {
  let tick = 0
  const log = toolLog(
    () => ++tick,
    () => {},
  )
  log.acp({ sessionUpdate: 'tool_call', toolCallId: 'private-id', kind: 'execute', rawInput: 'sensitive' })
  log.denied({ toolCallId: 'private-id' })
  log.acp({ sessionUpdate: 'tool_call_update', toolCallId: 'private-id', status: 'completed' })
  log.codex({ type: 'commandExecution', id: 'other-id', exitCode: 2, command: 'sensitive' }, true)
  const result = log.read()
  assert.deepEqual(
    result.tools.map((t) => t.state),
    ['denied', 'failed'],
  )
  assert.doesNotMatch(JSON.stringify(result), /private|sensitive|other-id/)
  const { s, e } = setup(t, async (id, prompt, model, signal, delta, list, effort, { meter }) => {
    meter.tools.codex({ type: 'fileChange', id: 'other-id', status: 'completed' }, true)
    return 'saved'
  })
  const { id } = e.action('create', { topic: 'test', members: ['codex'], kind: 'chat', body: 'test' })
  await done(e)
  assert.equal(s.read(id).at(-1).tools[0].kind, 'edit')
  assert.doesNotMatch(JSON.stringify(s.read(id)), /other-id/)
})

test('group first question honors mentions and stays paused for other members', async (t) => {
  const { s, e } = setup(t)
  const { id } = e.action('create', { ...params, body: '@antigravity please start' })
  await done(e)
  assert.deepEqual(
    s.read(id).map((m) => m.author),
    ['me', 'antigravity'],
  )
})
test('helpers do not inherit unrelated provider and publishing secrets', async () => {
  const { cleanEnv } = await import('../server/runtime.mjs')
  const env = Object.fromEntries(
    [
      'GITHUB_TOKEN',
      'OKH_WEBHOOK_KEY',
      'SSH_AUTH_SOCK',
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'GOOGLE_API_KEY',
      'GH_TOKEN',
      'AUTHORIZATION',
      'GIT_CONFIG_VALUE_0',
      'AWS_SECRET_ACCESS_KEY',
      'PATH',
      'HOME',
    ].map((k) => [k, 'fixture']),
  )
  assert.deepEqual(Object.keys(cleanEnv('codex', env)), ['OPENAI_API_KEY', 'PATH', 'HOME'])
  assert.deepEqual(Object.keys(cleanEnv('dsh', env)), ['DEEPSEEK_API_KEY', 'PATH', 'HOME'])
  assert.deepEqual(Object.keys(cleanEnv('antigravity', env)), ['GOOGLE_API_KEY', 'PATH', 'HOME'])
  assert.deepEqual(Object.keys(cleanEnv(undefined, env)), ['PATH', 'HOME'])
})
test('publication checks cover index paths and recognizable keys without printing matches', async () => {
  const { problem } = await import('../scripts/check-public.mjs')
  for (const name of [
    '.env.local',
    'a/.codex/auth.json',
    'state/data.sqlite-wal',
    'static/signing.key',
    'test/credentials.json',
    'tmp/oauth.json',
    'docs/captures/sample.md',
    'result.jsonl',
    'x.session',
  ])
    assert.ok(problem(name, Buffer.alloc(0)), name)
  for (const input of [
    's' + 'k-' + 'X'.repeat(32),
    'access_' + 'token="' + 'a'.repeat(29) + '"',
    'Bearer ' + 'x'.repeat(42),
    '/Users' + '/local' + '/repo/file',
    'https://' + 'user' + ':word' + '@example.invalid',
  ]) {
    const reason = problem('src/example.mjs', Buffer.from(input))
    assert.ok(reason && !reason.includes(input))
  }
  assert.equal(problem('docs/test.md', Buffer.from('use the CLI and log in locally')), null)
})

test('only restore whole-document escapes in Codex pastes, preserving literal code and ordinary backslashes', () => {
  const room = { origin: { source: 'codex', through: 10 } }
  const raw = [
    '\\### Notes',
    '1\\. \\*\\*stable\\*\\*',
    '&#x20;  \\- \\\x60C:\\map\\archive\\\x60',
    '\\\x60\\\x60\\\x60js',
    'const p = /\\d+\\.\\*/',
    '\\\x60\\\x60\\\x60',
  ].join('\\\n')
  const m = { seq: 1, author: 'me', body: raw }
  const fixed = presentMessage(room, m)
  assert.equal(
    fixed.body,
    '### Notes\n1. **stable**\n   - \x60C:\\map\\archive\x60\n\x60\x60\x60js\nconst p = /\\d+\\.\\*/\n\x60\x60\x60',
  )
  assert.equal(presentMessage(room, { ...m, author: 'codex' }).body, raw)
  assert.equal(presentMessage(room, { ...m, seq: 11 }).body, raw)
  assert.equal(
    presentMessage(room, { ...m, body: '\\# literal\\\n\\*\\*literal\\*\\*' }).body,
    '\\# literal\\\n\\*\\*literal\\*\\*',
  )
})

test('no text after a denied tool keeps a redacted receipt until retry', async (t) => {
  let count = 0
  const { s, e } = setup(t, async (_id, _msg, _m, _s, _cb, _l, _f, opts) => {
    if (count++) return 'recovered'
    opts.meter.tools.denied({ toolCallId: 'sensitive-id', kind: 'execute', command: 'sensitive-data' })
    return ''
  })
  const { id } = e.action('create', { topic: 'test', kind: 'chat', members: ['antigravity'], body: 'test' })
  await done(e)
  const r = s.room(id)
  assert.equal(r.state, 'paused')
  assert.equal(r.failedTools.tools[0].state, 'denied')
  assert.doesNotMatch(JSON.stringify(r), /sensitive/)
  e.action('resume', { id })
  await done(e)
  assert.equal(s.room(id).failedTools, undefined)
  assert.equal(s.read(id).at(-1).body, 'recovered')
})
test('native follow-up pins respect the remaining byte budget and exclude unmarked history and file contents', (t) => {
  const { s } = setup(t)
  const r = s.create({ topic: 'test', kind: 'chat', members: ['codex'] })
  const seq = s.post(r, 'me', 'pin task ' + '长文'.repeat(2500)).seq
  r.contextPins = [seq]
  s.set('files:' + seq, [{ name: 'secret.txt', id: 'input-id' }])
  s.set('text:input-id', 'do not resend')
  s.post(r, 'codex', 'unmarked')
  const before = s.post(r, 'me', 'ask').seq
  for (const limit of [0, 35, 1200, 24000]) {
    const { text, stats } = contextFor(s, r, before, 'task', limit, 'a', true)
    assert(Buffer.byteLength(text) <= limit)
    assert.equal(stats.total, 1)
    assert.doesNotMatch(text, /do not resend|secret.txt|unmarked/)
    if (limit >= 1200) assert.match(text, /pin task/)
  }
})

test('handoff keeps one room, restores unsent member choices and replays each responder exactly once', async (t) => {
  const calls = []
  const { s, e } = setup(t, async (id, prompt, model, signal, delta, l, effort, options) => {
    calls.push({ id, prompt, model, effort, options })
    return 'response-' + id + '-' + calls.length
  })
  const { id } = e.action('create', {
    kind: 'chat',
    topic: 'Offline ideas',
    members: ['codex'],
    body: 'goal-one',
  })
  await done(e)
  const before = s.room(id)
  s.save(before)
  const change = { id, from: 'codex', member: 'antigravity', model: 'a', effort: 'high' }
  const swap = (args) => e.action('handoff', { ...change, ...args }, { local: true })
  assert.throws(() => e.action('handoff', change))
  for (const member of ['claude', 'grok', 'me', 'codex']) assert.throws(() => swap({ member }))
  assert.throws(() => swap({ model: 'missing' }))
  assert.throws(() => swap({ model: 'b', effort: 'high' }))
  swap()
  assert.equal(s.room(id).handoff.from, 'codex')
  assert.equal(s.read(id).length, 2)
  assert.equal(calls.length, 1)
  assert.throws(() => e.action('post', { id, body: 'stale', expectedMember: 'codex' }), /成员已变化/)
  e.action('undoHandoff', { id }, { local: true })
  assert.deepEqual(s.room(id).members, ['codex'])
  swap()
  e.action('post', { id, body: 'next-two', expectedMember: 'antigravity' })
  assert.throws(() => swap({ from: 'antigravity', member: 'codex' }))
  await done(e)
  assert.equal(calls[1].effort, 'high')
  assert.equal(calls[1].options.sandbox, 'read-only')
  swap({ from: 'antigravity', member: 'codex', model: 'b', effort: '' })
  e.action('post', { id, body: 'return-three' })
  await done(e)
  assert.equal(s.rooms().length, 1)
  assert.equal(calls[2].model, 'b')
  for (const token of ['goal-one', 'response-codex-1', 'next-two', 'response-antigravity-2', 'return-three'])
    assert.equal(calls[2].prompt.split(token).length, 2)
  assert.deepEqual(
    s.read(id).map((m) => m.author),
    ['me', 'codex', 'me', 'antigravity', 'me', 'codex'],
  )
  assert.throws(() => e.action('undoHandoff', { id }, { local: true }))
})
test('discussion from a chat includes only the confirmed snapshot, capped review and named synthesis', async (t) => {
  const calls = []
  const { s, e } = setup(t, async (id, prompt) => {
    calls.push({ id, prompt })
    return 'reply-' + calls.length
  })
  const room = s.create({ kind: 'chat', topic: 'Decision', members: ['codex'] })
  s.post(room, 'me', 'snap-before')
  const through = s.post(room, 'codex', 'first-answer').seq
  const config = { ...params, fromRoom: room.id, through }
  assert.throws(() => e.action('create', config))
  assert.throws(() => e.action('create', { ...config, through: through + 1 }, { local: true }))
  const { id } = e.action('create', config, { local: true })
  s.post(room, 'me', 'snap-after')
  assert.equal(calls.length, 0)
  assert.throws(() => e.action('post', { id, body: '@codex only', discuss: true }))
  assert.throws(() => e.action('post', { id, body: 'wrong person', discuss: true, lead: 'grok' }))
  e.action('post', { id, body: 'one question', discuss: true, lead: 'antigravity', key: 'q1' })
  await done(e)
  assert.equal(calls.length, 5)
  for (const { prompt } of calls) {
    assert.match(prompt, /snap-before/)
    assert.match(prompt, /one question/)
    assert.doesNotMatch(prompt, /snap-after/)
  }
  for (const { prompt } of calls.slice(2)) assert.match(prompt, /reply-1.*reply-2/s)
  assert.match(calls[4].prompt, /reply-3.*reply-4.*汇总/s)
  assert.equal(calls[4].id, 'antigravity')
  assert.equal(s.read(id).at(-1).phase, 'synthesis')
  assert.equal(s.room(id).phase, undefined)
  assert.equal(s.room(id).state, 'open')
  assert.equal(s.read(room.id).length, 3)
  e.action('post', { id, body: '@codex continue' })
  await done(e)
  assert.equal(calls.length, 6)
})
test('guided discussion stops on a missing answer and will not start another round', async (t) => {
  let count = 0
  const { s, e } = setup(t, async (id) => {
    count++
    if (id === 'antigravity') throw new Error('missing')
    return 'ok'
  })
  const { id } = e.action('create', { ...params, body: 'write down options', discuss: true })
  await done(e)
  assert.equal(count, 2)
  assert.equal(s.room(id).phase, undefined)
  assert.equal(s.read(id).length, 2)
  assert.ok(s.room(id).groupIssues.antigravity)
})

test('four long answers and reviews keep the question and every member in the final turn', async (t) => {
  const seen = []
  const { s, e } = setup(t, async (_id, prompt) => {
    seen.push(prompt)
    const i = seen.length
    return 'BEGIN-' + i + ' ' + '讨论证据'.repeat(8300) + ' END-' + i
  })
  const { id } = e.action('create', {
    ...params,
    members: ['codex', 'antigravity', 'dsh', 'workbuddy'],
    body: 'Preserve the atlas decision and give a plan',
    discuss: true,
    lead: 'codex',
  })
  await done(e)
  assert.equal(seen.length, 9)
  for (const [i, input] of seen.entries()) {
    assert.match(input, /Preserve the atlas decision/)
    assert.ok(Buffer.byteLength(input) < 180000)
    const expected = i < 4 ? 0 : i < 8 ? 4 : 8
    for (let j = 1; j <= expected; j++) {
      assert.ok(
        input.includes('BEGIN-' + j) && input.includes('END-' + j),
        'missing peer ' + j + ' in call ' + (i + 1),
      )
    }
    if (expected < 8) assert.ok(!input.includes('BEGIN-' + (expected + 1)))
  }
  assert.match(seen[8], /"phase":"review"/)
  assert.match(seen[8], /"phase":"answers"/)
  assert(s.room(id).usage.history.partial)
})


test('standalone groups support opt-in local bots without copying their profile into another request', async (t) => {
  const calls = []
  const { s, e } = setup(t, async (member, prompt, model, signal, delta, list, effort, options) => {
    calls.push({ member, prompt, model, effort, options })
    return member + ' opinion'
  })
  const bot = {
    id: 'local:reviewer',
    persona: true,
    role: 'spot regressions',
    provider: 'workbuddy',
    model: 'a',
    effort: 'high',
    memory: 'chartreuse-notebook',
    name: 'Reviewer',
  }
  s.set('persona:' + bot.id, bot)
  const data = {
    ...params,
    members: [bot.id, 'antigravity'],
    body: 'Review migration',
    discuss: true,
    lead: bot.id,
  }
  assert.throws(() => e.action('create', data), /本机/)
  const { id } = e.action('create', data, { local: true })
  await done(e)
  assert.equal(calls.length, 5)
  const mine = calls.filter((c) => c.member === 'dsh')
  assert.equal(mine.length, 3)
  for (const c of mine) {
    assert.match(c.prompt, /spot regressions/)
    assert.match(c.prompt, /chartreuse-notebook/)
    assert.equal(c.effort, 'high')
    assert.equal(c.options.sandbox, 'read-only')
    assert(!c.options.cwd && !c.options.chat)
  }
  const peer = calls.filter((c) => c.member === 'antigravity')
  for (const c of peer) assert.doesNotMatch(c.prompt, /chartreuse-notebook|spot regressions/)
  assert.match(peer[1].prompt, /dsh opinion/)
  assert.equal(s.read(id).length, 6)
  assert.throws(() => e.action('post', { id, body: '@Reviewer test' }), /本机/)
  e.action('post', { id, body: '@Reviewer more' }, { local: true })
  await done(e)
  assert.equal(calls.length, 6)
  s.set('persona:' + bot.id, { ...bot, provider: 'codex' })
  e.action('post', { id, body: '@Reviewer no reroute' }, { local: true })
  await done(e)
  assert.equal(calls.length, 6)
  assert.match(s.room(id).groupIssues[bot.id], /变化/)
})
test('team work runs confirmed tasks in order, lets only Codex write after confirmation, then verifies', async (t) => {
  const calls = []
  let fail = false
  const { s, e, root, inv } = setup(t, async (id, prompt, model, _signal, _delta, _list, _level, options) => {
    if (prompt.startsWith('只进行讨论'))
      return JSON.stringify([
        { title: 'Edit', spec: 'Change file', target: 'nobody' },
        { title: 'Review', spec: 'Read it', target: 'antigravity' },
      ])
    calls.push({ id, prompt, options })
    if (fail && id === 'antigravity') throw new Error('boom')
    return 'Report ' + calls.length
  })
  inv.projects = [{ id: 'p', path: root, name: 'demo' }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { ...params, project: 'p' })
  const tasks = [
    { title: 'Edit', spec: 'Change file', target: 'codex' },
    { title: 'Review', spec: 'Read it', target: 'antigravity' },
  ]
  // Planning falls back to the writer for an unknown member.
  const plan = await e.coordinate(id, 'plan', 'codex')
  assert.deepEqual(
    plan.drafts.map((d) => d.target),
    ['codex', 'antigravity'],
  )
  assert.equal(s.room(id).plan.length, 2)
  assert.throws(() => e.action('teamRun', { id, tasks }), /本机/)
  assert.throws(
    () => e.action('teamRun', { id, tasks, access: 'workspace-write' }, { local: true }),
    /单独确认/,
  )
  assert.throws(
    () => e.action('teamRun', { id, tasks: [{ ...tasks[0], target: 'dsh' }] }, { local: true }),
    /可用的成员/,
  )
  e.action('teamRun', { id, tasks, access: 'workspace-write', confirmWrite: true, lead: 'codex' }, { local: true })
  assert.equal(s.room(id).plan, undefined)
  await done(e)
  assert.deepEqual(
    calls.map((c) => [c.id, c.options.sandbox, c.options.cwd === root, c.options.chat]),
    [
      ['codex', 'workspace-write', true, true],
      ['antigravity', 'read-only', true, true],
      ['codex', 'read-only', true, true],
    ],
  )
  assert.match(calls[1].prompt, /Report 1/)
  assert.match(calls[2].prompt, /验收/)
  const r = s.room(id)
  assert.equal(r.work.state, 'done')
  assert.deepEqual(
    r.work.tasks.map((t) => t.state),
    ['done', 'done'],
  )
  assert.deepEqual(
    s.read(id).map((m) => [m.author, m.phase, m.task]),
    [
      ['codex', 'work', 'Edit'],
      ['antigravity', 'work', 'Review'],
      ['codex', 'verify', undefined],
    ],
  )
  // A failure stops the run and never starts the next member.
  fail = true
  calls.length = 0
  e.action(
    'teamRun',
    { id, tasks: [tasks[1], tasks[0]], key: 'again' },
    { local: true },
  )
  await done(e)
  assert.deepEqual(
    calls.map((c) => c.id),
    ['antigravity'],
  )
  const failed = s.room(id)
  assert.equal(failed.work.state, 'failed')
  assert.deepEqual(
    failed.work.tasks.map((t) => t.state),
    ['failed', 'skipped'],
  )
  assert.equal(failed.phase, undefined)
  assert.ok(failed.groupIssues.antigravity)
})
test('writing team work checks the Git worktree first and records what changed', async (t) => {
  const { execFileSync } = await import('node:child_process')
  const { web, ticket } = await import('../server/web.mjs')
  const root = mkdtempSync(join(tmpdir(), 'harness-team-git-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo })
  git('init', '-q')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  const s = database(root)
  const inv = {
    agents: ['codex', 'antigravity'].map((id) => ({ id, name: id, model: 'a', models: [{ id: 'a' }] })),
    projects: [{ id: 'p', path: repo, name: 'repo' }],
  }
  registerFixtures(s, inv.projects)
  const app = web(s, '.', {
    load: async () => inv,
    ask: async (id, prompt, _m, _s, _d, _l, _e, options) => {
      if (prompt.includes('你的任务：') && options.sandbox === 'workspace-write')
        writeFileSync(join(options.cwd, 'b.txt'), 'new\n')
      return 'done'
    },
  })
  await app.refresh()
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  t.after(async () => {
    app.server.close()
    for (let i = 0; i < 150 && app.engine.running.size; i++) await delay(10)
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const url = 'http://127.0.0.1:' + app.server.address().port
  let cookie = ''
  const call = async (op, body) => {
    const r = await fetch(url + '/api/' + op, {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json', 'X-OKH': '1' },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: await r.json(), headers: r.headers }
  }
  cookie = (await call('pair', { token: ticket(s) })).headers.get('set-cookie').split(';')[0]
  const created = await call('create', { kind: 'meeting', group: true, members: ['codex', 'antigravity'], project: 'p' })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const { id } = created.body
  const { projectKey, ...clean } = (await call('teamCheck', { id, project: 'p' })).body
  assert.ok(projectKey)
  assert.deepEqual(clean, { git: true, count: 0, files: [], stat: '' })
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  const before = (await call('teamCheck', { id, project: 'p' })).body
  assert.equal(before.count, 1)
  assert.match(before.stat, /a\.txt/)
  const run = { id, project: 'p', projectKey, tasks: [{ title: 'Edit', spec: 'x', target: 'codex' }], access: 'workspace-write', confirmWrite: true, verify: false }
  const refused = await call('teamRun', { ...run, key: 'k1' })
  assert.equal(refused.status, 409)
  assert.match(refused.body.error, /1 处未提交/)
  // A read-only run never needs a clean tree.
  assert.equal((await call('teamRun', { ...run, access: 'read-only', key: 'k2' })).status, 200)
  for (let i = 0; i < 150 && app.engine.running.size; i++) await delay(10)
  assert.equal(s.room(id).work.changes, undefined)
  assert.equal((await call('teamRun', { ...run, allowDirty: true, key: 'k3' })).status, 200)
  for (let i = 0; i < 150 && app.engine.running.size; i++) await delay(10)
  const work = s.room(id).work
  assert.equal(work.state, 'done')
  assert.equal(work.baseline, 1)
  assert.deepEqual(
    work.changes.files.map((f) => f.path).sort(),
    ['a.txt', 'b.txt'],
  )
})
test('during team work the user can add notes, skip tasks, redo the running one and skip verification', async (t) => {
  const calls = []
  const gates = []
  const { s, e, root, inv } = setup(t, (id, prompt, _model, signal) => {
    if (!prompt.includes('你的任务：') && !prompt.includes('你负责验收')) return Promise.resolve('ok')
    calls.push({ id, prompt })
    return new Promise((ok, no) => {
      gates.push(() => ok('Report ' + calls.length))
      signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })
  })
  const until = async (test) => {
    for (let i = 0; i < 200 && !test(); i++) await delay(10)
    assert(test())
  }
  inv.projects = [{ id: 'p', path: root, name: 'demo' }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { ...params, project: 'p' })
  e.action(
    'teamRun',
    {
      id,
      lead: 'codex',
      tasks: [
        { title: 'A', spec: 'a', target: 'codex' },
        { title: 'B', spec: 'b', target: 'antigravity' },
        { title: 'C', spec: 'c', target: 'antigravity' },
      ],
    },
    { local: true },
  )
  await until(() => calls.length === 1)
  const [a, b, c] = s.room(id).work.tasks
  assert.equal(stateOf(s.room(id)), 'working')
  // A note is saved as a message and starts nobody.
  assert.throws(() => e.action('post', { id, body: 'x', discuss: true, key: 'n0' }, { local: true }), /补充文字/)
  e.action('post', { id, body: 'Use tabs, not spaces', key: 'n1' }, { local: true })
  assert.equal(s.room(id).work.notes.length, 1)
  assert.equal(calls.length, 1)
  assert.throws(() => e.action('teamTask', { id, task: c.id, op: 'skip' }), /本机/)
  assert.throws(() => e.action('teamTask', { id, task: c.id, op: 'redo' }, { local: true }), /正在执行/)
  e.action('teamTask', { id, task: c.id, op: 'skip', key: 's1' }, { local: true })
  assert.equal(s.room(id).work.tasks[2].state, 'skipped')
  // Redo aborts the running call and runs A again with the note.
  e.action('teamTask', { id, task: a.id, op: 'redo', key: 'r1' }, { local: true })
  await until(() => calls.length === 2)
  assert.equal(calls[1].id, 'codex')
  assert.match(calls[1].prompt, /你的任务：A/)
  assert.match(calls[1].prompt, /<用户补充>\nUse tabs, not spaces/)
  assert.doesNotMatch(calls[0].prompt, /用户补充/)
  gates[1]()
  await until(() => calls.length === 3)
  assert.equal(calls[2].id, 'antigravity')
  assert.match(calls[2].prompt, /<用户补充>\nUse tabs[\s\S]*你的任务：B/)
  // Only Codex may run read-only commands; ACP members read files and get the paths.
  assert.match(calls[1].prompt, /运行不修改文件的命令/)
  assert.doesNotMatch(calls[1].prompt, /本机沙盒/)
  assert.match(calls[2].prompt, /不能运行命令/)
  assert.match(calls[2].prompt, /\[本机沙盒\][\s\S]*项目相对路径/)
  gates[2]()
  await until(() => calls.length === 4)
  assert.match(calls[3].prompt, /你负责验收/)
  e.action('teamTask', { id, task: 'verify', op: 'skip', key: 'v1' }, { local: true })
  await done(e)
  const r = s.room(id)
  assert.equal(r.work.state, 'done')
  assert.equal(r.phase, undefined)
  assert.deepEqual(
    r.work.tasks.map((t) => [t.title, t.state]),
    [
      ['A', 'done'],
      ['B', 'done'],
      ['C', 'skipped'],
    ],
  )
  assert.deepEqual(
    s.read(id).map((m) => [m.author, m.phase || '', m.task || '']),
    [
      ['me', '', ''],
      ['codex', 'work', 'A'],
      ['antigravity', 'work', 'B'],
    ],
  )
  assert.throws(() => e.action('teamTask', { id, task: b.id, op: 'skip', key: 's2' }, { local: true }), /没有在执行/)
  // A note typed while the team worked is refused once the run has ended.
  const before = s.read(id).length
  assert.throws(
    () => e.action('post', { id, body: 'late note', note: true, key: 'n2' }, { local: true }),
    /团队执行已经结束/,
  )
  assert.equal(s.read(id).length, before)
  assert.equal(s.room(id).active, null)
})

test('a stopped or redone writer leaves its partial edits listed', async (t) => {
  let inspected = 0
  const calls = []
  const { s, e, root, inv } = setup(
    t,
    (id, prompt, _m, signal) => {
      if (!prompt.includes('你的任务：')) return Promise.resolve('ok')
      calls.push(id)
      return new Promise((_, no) =>
        signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))),
      )
    },
    async () => ({ git: true, count: ++inspected, files: [{ state: 'M', path: 'todo.mjs' }], stat: '' }),
  )
  inv.projects = [{ id: 'p', path: root, name: 'demo' }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { ...params, project: 'p' })
  e.action(
    'teamRun',
    {
      id,
      lead: 'codex',
      verify: false,
      access: 'workspace-write',
      confirmWrite: true,
      allowDirty: true,
      tasks: [{ title: 'A', spec: 'a', target: 'codex' }],
    },
    localTeam,
  )
  const until = async (test) => {
    for (let i = 0; i < 200 && !test(); i++) await delay(10)
    assert(test())
  }
  await until(() => calls.length === 1)
  const [a] = s.room(id).work.tasks
  e.action('teamTask', { id, task: a.id, op: 'redo', key: 'r1' }, localTeam)
  await until(() => calls.length === 2 && s.room(id).work.changes?.count >= 1)
  assert.deepEqual(s.room(id).work.changes.files, [{ state: 'M', path: 'todo.mjs' }])
  e.action('stop', { id, key: 'x1' }, localTeam)
  await done(e)
  const work = s.room(id).work
  assert.notEqual(work.state, 'running')
  assert.equal(work.changes.count, inspected)
})

test('a group linked to a project lets members read it while discussing', async (t) => {
  const calls = []
  const { s, e, root, inv } = setup(t, async (id, prompt, _m, _s, _d, _l, _e, options) => {
    calls.push({ id, prompt, cwd: options.cwd, sandbox: options.sandbox })
    return 'ok'
  })
  writeFileSync(join(root, 'todo.mjs'), 'export {}\n')
  inv.projects = [{ id: 'p', path: root, name: 'demo' }]
  registerFixtures(s, inv.projects)
  e.action('create', { ...params, project: 'p', body: '看看 todo.mjs', discuss: true, lead: 'codex' })
  await done(e)
  const first = calls.filter((c) => c.prompt.includes('看看 todo.mjs')).slice(0, 2)
  assert.deepEqual(first.map((c) => c.id).sort(), ['antigravity', 'codex'])
  for (const c of first) {
    assert.equal(c.cwd, root)
    assert.equal(c.sandbox, 'read-only')
    assert.match(c.prompt, /关联了项目「demo」：你可以只读查看/)
  }
  assert.match(first.find((c) => c.id === 'antigravity').prompt, /\[本机沙盒\][\s\S]*todo\.mjs/)
  assert.doesNotMatch(first.find((c) => c.id === 'codex').prompt, /本机沙盒/)
})

const localTeam = { local: true }
const teamTask = (title, target) => ({ title, spec: 'Check ' + title, target })

test('skipping twice while cancellation drains keeps the correct task, member and sandbox', async (t) => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  const { s, e, root, inv } = setup(t, async (member, input, _m, _s, _d, _l, _e, { sandbox }) => {
    calls.push([member, input.match(/你的任务：(.+)/)?.[1], sandbox])
    if (calls.length === 1) {
      started.resolve()
      await release.promise
    }
    return 'ok'
  })
  inv.projects = [{ id: 'p', path: root }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { ...params, project: 'p' })
  const tasks = [teamTask('A', 'antigravity'), teamTask('B', 'codex'), teamTask('C', 'antigravity')]
  e.action('teamRun', { id, tasks, access: 'workspace-write', confirmWrite: true, verify: false }, localTeam)
  await started.promise
  for (const item of s.room(id).work.tasks.slice(0, 2))
    e.action('teamTask', { id, task: item.id, op: 'skip' }, localTeam)
  release.resolve()
  await done(e)
  assert.deepEqual(calls, [['antigravity', 'A', 'read-only'], ['antigravity', 'C', 'read-only']])
  assert.deepEqual(s.read(id).map((m) => [m.author, m.task]), [['antigravity', 'C']])
  assert.deepEqual(s.room(id).work.tasks.map((task) => task.state), ['skipped', 'skipped', 'done'])
})

test('write approval cannot follow another client to a new project or a replaced directory', async (t) => {
  const { web, ticket } = await import('../server/web.mjs')
  const { s, inv, root } = setup(t)
  inv.projects = ['A', 'B'].map((id) => {
    const path = join(root, id)
    mkdirSync(path)
    return { id, path, name: id }
  })
  const checking = Promise.withResolvers()
  const release = Promise.withResolvers()
  let pause = false
  const calls = []
  registerFixtures(s, inv.projects)
  const app = web(s, '.', {
    load: async () => inv,
    inspectChanges: async (cwd) => {
      if (pause) {
        checking.resolve(cwd)
        await release.promise
      }
      return { git: true, count: 0, files: [], stat: '' }
    },
    ask: async (...args) => {
      calls.push(args.at(-1).cwd)
      return 'ok'
    },
  })
  await app.refresh()
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  t.after(() => {
    release.resolve()
    app.server.close()
  })
  const client = async () => {
    let cookie = ''
    const call = async (op, body) => {
      const res = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + op, {
        method: 'POST',
        headers: { cookie, 'Content-Type': 'application/json', 'X-OKH': '1' },
        body: JSON.stringify(body),
      })
      if (op === 'pair') cookie = res.headers.get('set-cookie').split(';')[0]
      return { status: res.status, body: await res.json() }
    }
    await call('pair', { token: ticket(s) })
    return call
  }
  const first = await client()
  const second = await client()
  const { id } = (await first('create', { ...params, project: 'A' })).body
  const { projectKey } = (await first('teamCheck', { id, project: 'A' })).body
  assert.ok(projectKey)
  const run = { id, project: 'A', projectKey, tasks: [teamTask('A', 'codex')], access: 'workspace-write', confirmWrite: true }
  assert.equal((await first('teamRun', { ...run, projectKey: undefined })).status, 409)
  pause = true
  const request = first('teamRun', run)
  const inspected = await Promise.race([checking.promise, request])
  assert.equal(inspected, realpathSync(inv.projects[0].path))
  assert.equal((await second('linkProject', { id, project: 'B' })).status, 200)
  release.resolve()
  assert.equal((await request).status, 409)
  assert.equal((await first('teamRun', run)).status, 409)
  assert.equal((await first('teamCheck', { id, project: 'A' })).status, 409)
  await second('linkProject', { id, project: 'A' })
  renameSync(inspected, inspected + '-old')
  mkdirSync(inspected)
  await app.refresh()
  assert.equal((await first('teamRun', run)).status, 409)
  assert.equal(s.room(id).work, undefined)
  assert.deepEqual(calls, [])
})

test('resuming a stopped plan preserves notes and reports beyond 2000 messages without restoring write access', async (t) => {
  const started = Promise.withResolvers()
  const calls = []
  const { s, e, inv, root } = setup(t, async (id, input, _m, signal, _d, _l, _e, { sandbox }) => {
    calls.push({ id, input, sandbox })
    if (calls.length === 2) {
      started.resolve()
      await new Promise((ok) => signal.addEventListener('abort', ok, { once: true }))
    }
    return 'report from ' + id
  })
  inv.projects = [{ id: 'p', path: root }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { ...params, project: 'p' })
  s.tx(() => {
    for (let i = 0; i < 2000; i++) s.append(id, 'me', 'earlier', [])
    const m = s.post(s.room(id), 'codex', 'Original plan')
    s.set('detail:' + m.seq, { phase: 'synthesis' })
  })
  const tasks = [teamTask('A', 'antigravity'), teamTask('B', 'codex')]
  e.action('teamRun', { id, tasks, access: 'workspace-write', confirmWrite: true }, localTeam)
  await started.promise
  e.action('post', { id, body: 'Use this additional requirement' }, localTeam)
  e.action('stop', { id }, localTeam)
  await done(e)
  const resume = s.room(id).work.id
  const retry = { id, tasks: tasks.slice(1), resume }
  e.action('teamRun', retry, localTeam)
  await done(e)
  assert.equal(calls.length, 4)
  for (const { input, sandbox } of calls.slice(2)) {
    assert.equal(sandbox, 'read-only')
    assert.match(input, /Original plan/)
    assert.match(input, /Use this additional requirement/)
    assert.match(input, /report from antigravity/)
  }
  assert.throws(() => e.action('teamRun', retry, localTeam), /原分工/)
  e.action('teamRun', { id, tasks: tasks.slice(1), verify: false }, localTeam)
  await done(e)
  assert.doesNotMatch(calls.at(-1).input, /Use this additional requirement|report from antigravity/)
})

test('skipping the entire queue during cancellation ends the run without a stale task or verifier', async (t) => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  const { s, e, inv, root } = setup(t, async (member) => {
    calls.push(member)
    started.resolve()
    await release.promise
    return 'discard this'
  })
  inv.projects = [{ id: 'p', path: root }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { ...params, project: 'p' })
  const tasks = [teamTask('A', 'antigravity'), teamTask('B', 'codex')]
  e.action('teamRun', { id, tasks, verify: true }, localTeam)
  await started.promise
  for (const { id: task } of s.room(id).work.tasks)
    e.action('teamTask', { id, op: 'skip', task }, localTeam)
  release.resolve()
  await done(e)
  assert.deepEqual(calls, ['antigravity'])
  assert.equal(s.room(id).work.state, 'done')
  assert.deepEqual(s.room(id).queue, [])
  assert.deepEqual(s.read(id), [])
})

test('a refreshed catalog cannot redirect the next writing task to a different path', async (t) => {
  const calls = []
  const { s, e, root, inv } = setup(t, async (member) => {
    calls.push(member)
    inv.projects = [{ id: 'p', path: join(root, 'other') }]
    return 'report'
  })
  mkdirSync(join(root, 'other'))
  inv.projects = [{ id: 'p', path: root }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { ...params, project: 'p' })
  const tasks = [teamTask('A', 'antigravity'), teamTask('B', 'codex')]
  e.action('teamRun', { id, tasks, access: 'workspace-write', confirmWrite: true }, localTeam)
  await done(e)
  assert.deepEqual(calls, ['antigravity'])
  assert.equal(s.room(id).work.state, 'failed')
  assert.match(s.room(id).work.tasks[1].error, /项目目录已变化/)
})

const waitUntil = async (test) => {
  for (let i = 0; i < 300 && !test(); i++) await delay(10)
  assert(test())
}
// Every call waits until the test answers, fails or aborts it.
function gated(t, inspect) {
  const calls = []
  const f = setup(t, (id, input, _m, signal, _d, _l, _e, options) => {
    const call = { id, input, sandbox: options.sandbox, task: input.match(/你的任务：(.+)/)?.[1] || '' }
    calls.push(call)
    return new Promise((ok, no) => {
      Object.assign(call, { ok: () => ok('Report ' + call.task), no })
      signal.addEventListener('abort', () => {
        call.aborted = true
        no(new Error('aborted'))
      })
    })
  }, inspect)
  f.inv.projects = [{ id: 'p', path: f.root, name: 'demo' }]
  registerFixtures(f.s, f.inv.projects)
  const members = ['codex', 'antigravity', 'dsh', 'workbuddy']
  const { id } = f.e.action('create', { kind: 'meeting', group: true, members, project: 'p' })
  const states = () => f.s.room(id).work.tasks.map((x) => x.state)
  // Calls that start together may arrive in any order.
  const call = (title) => calls.findLast((c) => c.task === title)
  return { ...f, id, calls, states, call }
}
const together = (title, target) => ({ ...teamTask(title, target), together: true })

test('read-only tasks marked to run together start at once, and a writing task waits and runs alone', async (t) => {
  const f = gated(t, async () => ({ git: true, count: 0, files: [], stat: '' }))
  const { id, e, s, calls, states, call } = f
  const tasks = [
    teamTask('A', 'antigravity'), together('B', 'dsh'), together('C', 'codex'), together('D', 'dsh'),
    together('E', 'antigravity'), teamTask('F', 'workbuddy'),
  ]
  e.action('teamRun', { id, tasks, access: 'workspace-write', confirmWrite: true, verify: false }, localTeam)
  await waitUntil(() => calls.length === 2)
  // Codex may write here, so it neither joins the others nor lets later ones pass it.
  assert.deepEqual(calls.map((c) => c.task).sort(), ['A', 'B'])
  assert.deepEqual(states(), ['running', 'running', 'queued', 'queued', 'queued', 'queued'])
  assert.deepEqual(s.room(id).responding, ['antigravity', 'dsh'])
  call('B').ok()
  await waitUntil(() => states()[1] === 'done')
  assert.equal(calls.length, 2)
  assert.equal(s.room(id).active, 'antigravity')
  call('A').ok()
  await waitUntil(() => calls.length === 3)
  assert.deepEqual([calls[2].task, calls[2].sandbox], ['C', 'workspace-write'])
  assert.match(calls[2].input, /Report A[\s\S]*Report B/)
  calls[2].ok()
  await waitUntil(() => calls.length === 5)
  assert.deepEqual(calls.slice(3).map((c) => [c.task, c.sandbox]).sort(), [['D', 'read-only'], ['E', 'read-only']])
  calls[3].ok()
  calls[4].ok()
  await waitUntil(() => calls.length === 6)
  assert.equal(calls[5].task, 'F')
  calls[5].ok()
  await done(e)
  assert.equal(s.room(id).work.state, 'done')
  assert.equal(s.read(id).length, 6)
})

test('one member never runs two tasks at once, and without the mark tasks stay in order', async (t) => {
  const { id, e, calls } = gated(t)
  e.action('teamRun', { id, tasks: [together('A', 'dsh'), together('B', 'dsh'), teamTask('C', 'codex')], verify: false }, localTeam)
  for (const [n, title] of ['A', 'B', 'C'].entries()) {
    await waitUntil(() => calls.length === n + 1)
    await delay(20)
    assert.equal(calls.length, n + 1)
    assert.equal(calls[n].task, title)
    calls[n].ok()
  }
  await done(e)
})

test('skipping or redoing one of several running tasks leaves the others running', async (t) => {
  const { id, e, s, calls, states, call } = gated(t)
  e.action('teamRun', { id, tasks: [teamTask('A', 'antigravity'), together('B', 'dsh'), together('C', 'codex'), teamTask('D', 'codex')], verify: false }, localTeam)
  await waitUntil(() => calls.length === 3)
  const [a, b] = s.room(id).work.tasks
  e.action('teamTask', { id, task: b.id, op: 'skip' }, localTeam)
  await waitUntil(() => call('B').aborted)
  assert.deepEqual(states(), ['running', 'skipped', 'running', 'queued'])
  assert(!call('A').aborted && !call('C').aborted)
  e.action('post', { id, body: 'Use tabs' }, localTeam)
  e.action('teamTask', { id, task: a.id, op: 'redo' }, localTeam)
  await waitUntil(() => calls.length === 4)
  assert.equal(calls[3].task, 'A')
  assert.match(calls[3].input, /<用户补充>\nUse tabs/)
  assert(!call('C').aborted)
  call('C').ok()
  calls[3].ok()
  await waitUntil(() => calls.length === 5)
  assert.equal(calls[4].task, 'D')
  calls[4].ok()
  await done(e)
  assert.deepEqual(states(), ['done', 'skipped', 'done', 'done'])
})

test('a failed task lets the ones beside it finish, then ends the run and can be continued', async (t) => {
  const { id, e, s, calls, states, call } = gated(t)
  e.action('teamRun', { id, tasks: [teamTask('A', 'antigravity'), together('B', 'dsh'), teamTask('C', 'codex')] }, localTeam)
  await waitUntil(() => calls.length === 2)
  call('A').no(new Error('quota exceeded'))
  await waitUntil(() => states()[0] === 'failed')
  assert.deepEqual(states(), ['failed', 'running', 'queued'])
  assert.equal(s.room(id).work.state, 'running')
  call('B').ok()
  await done(e)
  assert.deepEqual(states(), ['failed', 'done', 'skipped'])
  assert.equal(s.room(id).work.state, 'failed')
  assert.equal(calls.length, 2)
  // Continuing keeps the report that was finished beside the failure.
  e.action('teamRun', { id, tasks: [teamTask('A', 'codex')], resume: s.room(id).work.id, verify: false }, localTeam)
  await waitUntil(() => calls.length === 3)
  assert.match(calls[2].input, /Report B/)
  // Stop ends every running call.
  e.action('stop', { id }, localTeam)
  await done(e)
  assert(calls[2].aborted)
})

test('after a failed reply another member answers the same question, without inherited write access', async (t) => {
  const calls = []
  const { s, e, root, inv } = setup(t, async (id, input, _m, _s, _d, _l, _e, options) => {
    calls.push({ id, input, sandbox: options.sandbox })
    if (id === 'codex' && calls.length > 1) throw new Error('usage limit reached')
    return 'answer from ' + id
  })
  inv.projects = [{ id: 'p', path: root, name: 'demo' }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { kind: 'chat', members: ['codex'], topic: 'T', project: 'p', body: 'first' }, localTeam)
  await done(e)
  e.action('post', { id, body: 'fix the parser', access: 'workspace-write' }, localTeam)
  await done(e)
  let r = s.room(id)
  assert.deepEqual([r.state, r.errorKind], ['paused', 'limit'])
  const hand = { id, member: 'antigravity', from: 'codex', resend: true }
  assert.throws(() => e.action('handoff', hand), /本机/)
  assert.throws(() => e.action('handoff', { ...hand, member: 'codex' }, localTeam), /直连/)
  e.action('handoff', hand, localTeam)
  await done(e)
  r = s.room(id)
  assert.deepEqual([r.state, r.error, r.errorKind, r.handoff, r.requestAccess], ['open', null, undefined, undefined, undefined])
  assert.deepEqual(r.members, ['antigravity'])
  assert.deepEqual(s.read(id).map((m) => [m.author, m.body]), [
    ['me', 'first'], ['codex', 'answer from codex'], ['me', 'fix the parser'], ['antigravity', 'answer from antigravity'],
  ])
  assert.equal(calls.at(-1).sandbox, 'read-only')
  assert.match(calls.at(-1).input, /first[\s\S]*fix the parser/)
  assert.throws(() => e.action('handoff', { ...hand, member: 'codex', from: 'antigravity' }, localTeam), /等待重新回答/)
})

test('a conversation can be branched only here, and writing in an archived one brings it back', async (t) => {
  const { s, e } = setup(t)
  const { id } = e.action('create', { kind: 'chat', members: ['codex'], topic: 'T', body: 'one' })
  await done(e)
  const [q, a] = s.read(id)
  assert.throws(() => e.action('branch', { id, seq: a.seq }), /本机/)
  const copy = e.action('branch', { id, seq: a.seq, key: 'b1' }, localTeam)
  // The same request sent twice makes one branch.
  assert.equal(e.action('branch', { id, seq: a.seq, key: 'b1' }, localTeam).id, copy.id)
  assert.equal(s.rooms().length, 2)
  e.action('post', { id: copy.id, body: 'another way' }, localTeam)
  await done(e)
  assert.equal(s.read(copy.id).length, 4)
  assert.equal(s.read(id).length, 2)
  assert.equal(e.action('branch', { id, seq: q.seq }, localTeam).draft, 'one')
  s.set('room:' + id, { ...s.room(id), archived: 1 })
  e.action('post', { id, body: 'again' }, localTeam)
  assert.equal(s.room(id).archived, undefined)
  await done(e)
})
