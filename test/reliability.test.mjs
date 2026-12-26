import { registerFixtures } from './fixtures.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import pkg from '../package.json' with { type: 'json' }
import { database } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { web, ticket } from '../server/web.mjs'
import { clearFailures, explain, failures, recordFailure } from '../server/failures.mjs'
import { readVerdict } from '../server/verdict.mjs'
import { reviewDiff } from '../server/review.mjs'
import { macApp, notices } from '../server/system.mjs'
import { runDesktopHelper } from '../server/grok.mjs'

test('an unavailable Mac bridge cannot leave startup waiting for its output', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'okh-helper-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const probe = runDesktopHelper(join(root, 'absent.swift'), join(root, 'absent'), { action: 'probe' }, new AbortController().signal)
  const timer = new AbortController()
  try {
    assert.deepEqual(await Promise.race([probe, delay(1500, 'timeout', { signal: timer.signal })]), { error: 'helper' })
  } finally {
    timer.abort()
  }
})

const local = { local: true }
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' })
async function until(ready) {
  for (let i = 0; i < 300; i++) {
    if (await ready()) return
    await delay(10)
  }
  assert.fail('timeout')
}
function repo(root) {
  const path = join(root, 'repo')
  mkdirSync(path)
  git(path, 'init', '-q')
  writeFileSync(join(path, 'a.txt'), 'one\n')
  writeFileSync(join(path, '.env'), 'KEY=before\n')
  git(path, 'add', '-f', '.')
  git(path, 'commit', '-qm', 'init')
  return realpathSync(path)
}
function setup(t, ask, notice) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-reliable-')))
  const s = database(root)
  const inv = {
    agents: ['codex', 'antigravity', 'dsh'].map((id) => ({ id, name: id, model: 'a', models: [{ id: 'a' }] })),
    projects: [],
  }
  const e = engine(s, () => inv, ask, undefined, async () => ({ git: true, count: 0, files: [], stat: '' }), undefined, null, notice)
  t.after(async () => {
    await until(() => !e.running.size && !e.reviewing.size)
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { s, e, inv, root }
}
async function serve(t, options, prepare = () => {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-reliable-web-')))
  const s = database(root)
  prepare(s, root)
  const app = web(s, '.', options)
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  t.after(async () => {
    app.server.close()
    app.server.closeAllConnections()
    await until(() => !app.engine.running.size && !app.engine.reviewing.size)
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  let cookie = ''
  const call = async (op, body = {}) => {
    const r = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + op, {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json', 'X-OKH': '1' },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: await r.json(), headers: r.headers }
  }
  cookie = (await call('pair', { token: ticket(s) })).headers.get('set-cookie').split(';')[0]
  return { app, s, root, call }
}

test('only an explicit closing line counts as a pass', () => {
  const read = (text) => readVerdict(text, '验收结论')
  assert.equal(read('都做完了，12 项测试通过。'), 'unclear')
  assert.equal(read('一切正常\n\n验收结论：通过'), 'passed')
  assert.equal(read('**验收结论：** **通过**'), 'passed')
  assert.equal(read('验收结论: `不通过`'), 'failed')
  for (const word of ['未通过', '部分通过', '有条件通过']) assert.equal(read('验收结论：' + word), 'failed')
  assert.equal(read('验收结论：无法确认'), 'unclear')
  // A verifier may quote the choices first. Its last line is the decision.
  assert.equal(read('验收结论：通过\n重新核对后：\n验收结论：不通过'), 'failed')
  assert.equal(read('审查结论：通过'), 'unclear')
  assert.equal(read(''), 'unclear')
})

test('a failed verification stays red, and rework carries its report without restoring write access', async (t) => {
  const calls = []
  let verdict = '缺少测试\n\n验收结论：不通过'
  const { s, e, inv, root } = setup(t, async (id, input, _m, _s, _d, _l, _e, { sandbox }) => {
    calls.push({ id, input, sandbox })
    return input.includes('你负责验收') ? verdict : 'report from ' + id
  })
  inv.projects = [{ id: 'p', path: root }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { kind: 'meeting', group: true, members: ['codex', 'antigravity'], project: 'p' })
  const m = s.post(s.room(id), 'codex', 'The plan')
  s.set('detail:' + m.seq, { phase: 'synthesis' })
  const task = { title: 'Edit', spec: 'Do it', target: 'codex' }
  e.action('teamRun', { id, tasks: [task] }, local)
  await until(() => s.room(id).work.state === 'done')
  const first = s.room(id).work
  assert.equal(first.verdict.state, 'failed')
  assert.match(s.bodyAt(id, first.verdict.seq), /缺少测试/)
  assert.match(calls.at(-1).input, /验收结论：无法确认/)
  await until(() => !e.running.size)
  verdict = '补上了\n验收结论：通过'
  const rework = { id, tasks: [{ ...task, title: 'Rework' }], resume: first.id }
  e.action('teamRun', rework, local)
  await until(() => s.room(id).work.id !== first.id && s.room(id).work.state === 'done')
  await until(() => !e.running.size)
  assert.match(calls.at(-2).input, /<上次验收意见>\n缺少测试/)
  assert.match(calls.at(-2).input, /report from codex/)
  assert.equal(calls.at(-2).sandbox, 'read-only')
  const second = s.room(id).work
  assert.equal(second.verdict.state, 'passed')
  // A passed run has nothing to rework.
  assert.throws(() => e.action('teamRun', { ...rework, resume: second.id }, local), /原分工/)
})

test('provider errors are explained by kind, and the local record hides personal details', (t) => {
  const { s } = setup(t, async () => 'ok')
  const kind = (err) => explain(err).kind
  assert.equal(kind(Object.assign(Error('x'), { status: 502, detail: ['usageLimitExceeded', 'usage limit'] })), 'limit')
  assert.equal(kind(Object.assign(Error('Authentication required'), { code: -32000 })), 'access')
  assert.equal(kind(Object.assign(Error('成员进程已退出'), { kind: 'exited', detail: '' })), 'exited')
  assert.equal(kind(Error('响应超时')), 'timeout')
  assert.equal(kind(Error('fetch failed: ECONNREFUSED')), 'network')
  // Our own checks already say what to do.
  assert.equal(explain(Object.assign(Error('项目已离线，请刷新'), { status: 400 })).message, '项目已离线，请刷新')
  const secret = 'sk-' + 'a1B2c3D4'.repeat(5)
  const folder = ['', 'Users', 'jane', 'work'].join('/')
  const raw = `401 for jane.doe@example.com at ${folder} key ${secret}`
  const shown = recordFailure(s, Error(raw), { member: 'codex', phase: 'chat', channel: 'direct' })
  assert.match(shown, /登录/)
  const saved = JSON.stringify(failures(s))
  assert.doesNotMatch(saved, /jane|example\.com/)
  assert.ok(!saved.includes(secret))
  assert.match(saved, /401/)
  for (let i = 0; i < 60; i++) recordFailure(s, Error('timeout ' + i), { member: 'codex', phase: 'chat' })
  assert.equal(failures(s).length, 50)
  assert.match(failures(s)[0].detail, /59/)
  clearFailures(s)
  assert.deepEqual(failures(s), [])
})

test('a failed chat shows the reason and is recorded, while a stopped one is not', async (t) => {
  let stop = false
  const { s, e } = setup(t, async (_id, _p, _m, signal) => {
    if (!stop) throw Object.assign(Error('Codex 未完成回复'), { status: 502, detail: 'You have hit your usage limit' })
    await new Promise((_, no) => signal.addEventListener('abort', () => no(Error('aborted')), { once: true }))
  })
  const { id } = e.action('create', { kind: 'chat', topic: 'Chat', members: ['codex'] })
  e.action('post', { id, body: 'hi' })
  await until(() => s.room(id).error)
  assert.match(s.room(id).error, /额度已用完/)
  assert.equal(failures(s)[0].kind, 'limit')
  assert.equal(failures(s)[0].member, 'codex')
  stop = true
  await until(() => !e.running.size)
  e.action('resume', { id })
  await until(() => s.room(id).active)
  e.action('stop', { id })
  await until(() => !e.running.size)
  assert.equal(failures(s).length, 1)
})

// The stand-in is found first through HOME, so no installed CLI is started.
test('a crashed member process keeps what it printed as the reason', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'okh-crash-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, '.local', 'bin'), { recursive: true })
  const agy = join(home, '.local', 'bin', 'agy')
  writeFileSync(agy, '#!/bin/sh\necho "error: 429 Too Many Requests" >&2\nexit 1\n')
  chmodSync(agy, 0o755)
  const url = (name) => JSON.stringify(new URL('../server/' + name, import.meta.url).href)
  const script = `
    import { answer } from ${url('local.mjs')}
    import { explain } from ${url('failures.mjs')}
    try { await answer('antigravity', 'hi', '', AbortSignal.timeout(8000), () => {}, false, '', { cwd: ${JSON.stringify(home)} }) }
    catch (err) { const { kind, detail } = explain(err); console.log(JSON.stringify({ kind, detail })) }
    process.exit()`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, HOME: home, OKH_HOME: home },
    encoding: 'utf8',
    timeout: 12000,
  })
  const { kind, detail } = JSON.parse(out)
  assert.equal(kind, 'limit')
  assert.match(detail, /429 Too Many Requests/)
})

test('a second member reviews one reply read-only, beside the conversation instead of inside it', async (t) => {
  const calls = []
  const notes = []
  let answer = async () => '第 1 行有错\n审查结论：需要修改'
  const { s, e, inv, root } = setup(
    t,
    async (id, input, _m, signal, _d, _l, _e, options) => {
      calls.push({ id, input, options })
      return id === 'codex' ? 'changed a.txt' : answer(signal)
    },
    (r, kind) => notes.push([r.id, kind]),
  )
  const path = repo(root)
  inv.projects = [{ id: 'p', path, name: 'repo' }]
  registerFixtures(s, inv.projects)
  const { id } = e.action('create', { kind: 'chat', topic: 'Chat', members: ['codex'], project: 'p' })
  e.action('post', { id, body: 'Change a.txt please' }, local)
  await until(() => s.recent(id, 1)[0]?.author === 'codex' && !e.running.size)
  writeFileSync(join(path, 'a.txt'), 'two\n')
  writeFileSync(join(path, '.env'), 'KEY=private-value\n')
  writeFileSync(join(path, 'new.txt'), 'n\n')
  const reply = s.recent(id, 1)[0]
  assert.throws(() => e.review({ id, seq: reply.seq, member: 'codex' }, true), /另一位/)
  assert.throws(() => e.review({ id, seq: reply.seq, member: 'antigravity' }, false), /本机/)
  assert.throws(() => e.review({ id, seq: reply.seq - 1, member: 'antigravity' }, true), /回复/)
  e.review({ id, seq: reply.seq, member: 'antigravity' }, true)
  assert.throws(() => e.review({ id, seq: reply.seq, member: 'antigravity' }, true), /等待/)
  await until(() => !e.reviewing.size)
  const { input, options } = calls.at(-1)
  assert.equal(options.sandbox, 'read-only')
  assert.equal(options.cwd, path)
  assert.match(input, /Change a\.txt please/)
  assert.match(input, /\+two/)
  assert.match(input, /new\.txt/)
  assert.doesNotMatch(input, /private-value/)
  const [saved] = e.reviews(id)
  assert.equal(saved.state, 'done')
  assert.equal(saved.verdict, 'failed')
  assert.equal(saved.seq, reply.seq)
  assert.equal(s.recent(id, 9).length, 2)
  assert.deepEqual(notes, [[id, 'settled'], [id, 'review']])
  // Stopping keeps a clear record; a restart cannot leave one spinning.
  answer = (signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(Error('aborted'))))
  const { review } = e.review({ id, seq: reply.seq, member: 'antigravity' }, true)
  await until(() => calls.length === 3)
  e.stopReview({ id, review }, true)
  await until(() => !e.reviewing.size)
  assert.equal(e.reviews(id).at(-1).state, 'stopped')
  assert.deepEqual(notes, [[id, 'settled'], [id, 'review']])
  assert.equal(failures(s).length, 0)
  s.set('reviews:' + id, [{ ...saved, state: 'running' }])
  e.recover()
  assert.equal(e.reviews(id)[0].state, 'stopped')
})

test('the Mac reports a failed review without promising an opinion or including the error', async (t) => {
  const sent = []
  const { s, e } = setup(
    t,
    async () => { throw Error('private provider error') },
    (room, kind) => alerts.send(room, kind),
  )
  const alerts = notices(s, () => 'Codex', { notify: (v) => sent.push(v) })
  const r = s.create({ kind: 'chat', topic: 'Chat', members: ['codex'] })
  const reply = s.post(r, 'codex', 'private reply')
  e.review({ id: r.id, seq: reply.seq, member: 'antigravity' }, true)
  await until(() => !e.reviewing.size)
  assert.equal(e.reviews(r.id)[0].state, 'failed')
  assert.deepEqual(sent, [{ id: r.id, title: r.topic, body: '审查未完成' }])
})

test('the review material names private files but never includes their contents', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'okh-diff-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = repo(root)
  assert.deepEqual(await reviewDiff(path), { count: 0, added: [], diff: '', partial: false })
  writeFileSync(join(path, '.env'), 'KEY=after\n')
  writeFileSync(join(path, 'api_key.txt'), 'x\n')
  writeFileSync(join(path, 'a.txt'), 'x'.repeat(60000) + '\n')
  const value = await reviewDiff(path)
  assert.equal(value.count, 3)
  assert.deepEqual(value.added, [])
  assert.doesNotMatch(value.diff, /KEY/)
  assert.equal(value.partial, true)
  assert.ok(value.diff.length <= 48000)
  // A folder without Git still works; there is just nothing to show.
  const plain = join(root, 'plain')
  mkdirSync(plain)
  assert.equal((await reviewDiff(plain)).diff, '')
})

test('notifications skip the conversation in front of the user and never include a reply', (t) => {
  const { s } = setup(t, async () => 'ok')
  const sent = []
  let at = 1000
  const n = notices(s, () => 'Codex', { notify: (v) => sent.push(v) }, { now: () => at })
  const r = { id: 'room-1', topic: 'Plan', members: ['codex'], reason: null }
  n.send(r, 'settled')
  assert.deepEqual(sent.pop(), { id: 'room-1', title: 'Plan', body: 'Codex 已回复' })
  n.presence({ view: 'view-0001', focused: true, id: 'room-1' })
  n.send(r, 'settled')
  assert.equal(sent.length, 0)
  n.send({ ...r, id: 'room-2' }, 'approval')
  assert.match(sent.pop().body, /审批/)
  // A page that vanished without saying so stops counting.
  at += 60000
  n.send(r, 'settled')
  assert.equal(sent.length, 1)
  sent.length = 0
  n.presence({ view: 'view-0001', focused: true, id: 'room-1' })
  n.presence({ view: 'view-0001', focused: false })
  n.send({ ...r, reason: 'error', error: '等待超时' }, 'settled')
  assert.match(sent.pop().body, /没有完成：等待超时/)
  const work = { state: 'done', ended: Date.now(), verdict: { state: 'failed' } }
  n.send({ ...r, group: true, work }, 'settled')
  assert.match(sent.pop().body, /验收没有通过/)
  s.set('notify', false)
  n.send(r, 'settled')
  assert.equal(sent.length, 0)
  assert.throws(() => n.presence({ view: '../x', focused: true }))
  assert.equal(macApp(join(tmpdir(), 'missing-okh-binary')), null)
  // The Mac binary is only ever given an explicit login action.
  assert.match(readFileSync(new URL('../mac/LoginService.plist', import.meta.url), 'utf8'), /--serve/)
})

test('the page opens with the members found last time and replaces them once checked', async (t) => {
  const gate = Promise.withResolvers()
  const agents = (model) => [{ id: 'codex', name: 'Codex', model, models: [{ id: model, label: model }] }]
  const { app, s, call } = await serve(
    t,
    { load: () => gate.promise, ask: async () => 'ok', remember: true, system: null },
    (s) => s.set('last-members', { version: pkg.version, agents: agents('old'), clients: [] }),
  )
  const checking = app.refresh()
  await until(async () => !(await call('state')).body.loading)
  let state = (await call('state')).body
  assert.equal(state.checking, true)
  assert.equal(state.agents.find((a) => a.id === 'codex').models[0].id, 'old')
  gate.resolve({ agents: agents('new'), projects: [] })
  await checking
  state = (await call('state')).body
  assert.equal(state.checking, false)
  assert.equal(state.agents.find((a) => a.id === 'codex').models[0].id, 'new')
  assert.equal(s.get('last-members').agents[0].model, 'new')
})

test('members saved by another version are not used', async (t) => {
  const gate = Promise.withResolvers()
  const { app, call } = await serve(
    t,
    { load: () => gate.promise, ask: async () => 'ok', remember: true, system: null },
    (s) => s.set('last-members', { version: '0.0.1', agents: [{ id: 'codex', name: 'Old', models: [{ id: 'x' }] }], clients: [] }),
  )
  const checking = app.refresh()
  await delay(80)
  assert.equal((await call('state')).body.loading, true)
  gate.resolve({ agents: [], projects: [] })
  await checking
  assert.equal((await call('state')).body.loading, false)
})

test('an open page receives reviews and late file summaries, and the system settings', async (t) => {
  const jobs = []
  const system = {
    notify: async (v) => jobs.push(v),
    status: async () => 'allowed',
    login: async (action) => (jobs.push(action), action === 'on' ? 'enabled' : 'off'),
  }
  const agents = ['codex', 'antigravity'].map((id) => ({ id, name: id, model: 'a', models: [{ id: 'a' }] }))
  const { app, s, call } = await serve(t, {
    load: async () => ({ agents, projects: [] }),
    ask: async (id) => (id === 'codex' ? 'done' : '没有问题\n审查结论：通过'),
    system,
  })
  await app.refresh()
  const { id } = (await call('create', { kind: 'chat', topic: 'Chat', members: ['codex'] })).body
  await call('post', { id, body: 'hi', key: 'k1' })
  await until(() => s.recent(id, 1)[0]?.author === 'codex' && !app.engine.running.size)
  const { seq } = s.recent(id, 1)[0]
  // Nobody is looking at this conversation, so the Mac is told about it.
  assert.deepEqual(jobs.splice(0), [{ id, title: s.room(id).topic, body: 'codex 已回复' }])
  const before = (await call('state', { id, since: seq })).body
  s.set('detail:' + seq, { changes: { at: 5, count: 1, files: [], stat: '' } })
  const after = (await call('state', { id, since: seq, revision: before.revision })).body
  assert.deepEqual(after.selected.messages, [])
  assert.equal(after.selected.changes[seq].count, 1)
  assert.equal((await call('presence', { view: 'view-0001', focused: true, id })).status, 200)
  assert.equal((await call('review', { id, seq, member: 'antigravity', key: 'k2' })).status, 200)
  await until(() => !app.engine.reviewing.size)
  const shown = (await call('state', { id, since: seq, revision: after.revision })).body
  assert.equal(shown.selected.reviews[0].verdict, 'passed')
  assert.equal(jobs.length, 0)
  const value = (await call('system')).body
  assert.deepEqual([value.app, value.notify, value.permission, value.login], [true, true, 'allowed', 'off'])
  assert.deepEqual(jobs.splice(0), ['status'])
  assert.equal((await call('system', { login: 'on', notify: false })).body.notify, false)
  assert.deepEqual(jobs.splice(0), ['on'])
  await call('system', { login: 'rm -rf' })
  assert.deepEqual(jobs, ['status'])
})
