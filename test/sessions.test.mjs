import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { database, hash } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { web } from '../server/web.mjs'
import { rememberLocal } from '../server/projects.mjs'
import { agentSessions, ownSession } from '../server/sessions.mjs'

const agents = ['antigravity', 'codex', 'dsh'].map((id) => ({
  id, name: id, models: [{ id: 'm1', efforts: [] }, { id: 'm2', efforts: [] }], model: 'm1',
}))
function setup(t, options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-sessions-')))
  const s = database(root)
  const log = []
  let serial = 0
  const control = { resume: true, hold: null, reply: (text) => 'reply ' + text.slice(-20), fail: null }
  const open = async (provider, o) => {
    if (o.resume && !control.resume) throw Error('gone')
    log.push({ open: provider, resume: o.resume, sandbox: o.sandbox, mode: o.mode, cwd: o.cwd })
    let alive = true, stop
    const link = {
      id: o.resume || provider + '-' + ++serial,
      mode: provider === 'codex' ? undefined : o.sandbox === 'ask' ? 'default' : 'plan',
      resumable: provider !== 'codex',
      alive: () => alive,
      async prompt({ text, model, active, approve }) {
        active()
        log.push({ prompt: text, model, id: link.id, ...(approve ? { asks: true } : {}) })
        if (control.wants) return control.wants(approve)
        if (control.fail) throw Error(control.fail)
        if (control.hold) await Promise.race([control.hold, new Promise((r) => { stop = r })])
        return control.reply(text)
      },
      async cancel() { log.push({ cancel: link.id }); stop?.() },
      async close() { alive = false; log.push({ close: link.id }) },
      die() { alive = false },
    }
    if (provider === 'codex') link.steer = async (text) => {
      if (control.refuse) throw Error('turn ended')
      log.push({ steer: text })
    }
    control.link = link
    return link
  }
  const sessions = agentSessions(s, { open, cancelMs: 200, ...options })
  const projects = []
  const e = engine(s, () => ({ agents, projects }), undefined, undefined, undefined, null, sessions)
  t.after(() => { sessions.close(); s.db.close(); rmSync(root, { recursive: true, force: true }) })
  const idle = async (id) => {
    for (let i = 0; i < 200 && (e.running.has(id) || s.room(id).active); i++) await delay(5)
    return s.room(id)
  }
  const start = async (member, body) => {
    const { id } = e.action('create', { kind: 'chat', members: [member], topic: 't', body }, { local: true })
    await idle(id)
    return id
  }
  const say = async (id, body, extra) => { e.action('post', { id, body, ...extra }, { local: true }); return idle(id) }
  return { s, e, log, control, sessions, projects, start, say, idle, prompts: () => log.filter((x) => x.prompt) }
}

test('one session serves a conversation and later messages carry no history', async (t) => {
  const f = setup(t)
  const id = await f.start('antigravity', '第一个问题')
  await f.say(id, '第二个问题')
  assert.equal(f.log.filter((x) => x.open).length, 1)
  const [a, b] = f.prompts()
  assert.match(a.prompt, /第一个问题/)
  assert.equal(b.prompt, '第二个问题')
  assert.equal(f.s.room(id).usage.history.session, true)
  assert(ownSession(f.s, 'antigravity', hash('agy:antigravity-cli:antigravity-1')))
})

test('an exited process resumes the same session, and a lost one restarts with full history', async (t) => {
  const f = setup(t)
  const id = await f.start('antigravity', '第一个问题')
  f.control.link.die()
  await f.say(id, '第二个问题')
  const again = f.log.filter((x) => x.open).at(-1)
  assert.deepEqual([again.resume, again.mode], ['antigravity-1', 'plan'])
  assert.equal(f.prompts().at(-1).prompt, '第二个问题')
  f.control.link.die()
  f.control.resume = false
  await f.say(id, '第三个问题')
  assert.equal(f.prompts().at(-1).id, 'antigravity-2')
  assert.match(f.prompts().at(-1).prompt, /第一个问题[\s\S]*第二个问题[\s\S]*第三个问题/)
  assert.equal(f.s.room(id).usage.history.session, undefined)
})

test('a private Codex thread cannot be resumed, and never reuses wider access', async (t) => {
  const f = setup(t)
  const id = await f.start('codex', '第一个问题')
  await f.say(id, '放开', { access: 'danger-full-access', confirmFull: true })
  await f.say(id, '收回')
  assert.deepEqual(f.log.filter((x) => x.open).map((x) => x.sandbox), ['read-only', 'danger-full-access', 'read-only'])
  assert.match(f.prompts().at(-1).prompt, /第一个问题[\s\S]*放开[\s\S]*收回/)
  f.control.link.die()
  await f.say(id, '继续')
  assert.equal(f.log.filter((x) => x.open).at(-1).resume, undefined)
  assert.match(f.prompts().at(-1).prompt, /第一个问题/)
})

test('switching members or compressing history starts a new session with what was said', async (t) => {
  const f = setup(t)
  const id = await f.start('antigravity', '第一个问题')
  f.e.action('handoff', { id, from: 'antigravity', member: 'dsh', model: 'm1' }, { local: true })
  await f.say(id, '换人')
  assert.equal(f.log.filter((x) => x.open).at(-1).open, 'dsh')
  assert.match(f.prompts().at(-1).prompt, /第一个问题[\s\S]*换人/)
  const r = f.s.room(id)
  f.s.save({ ...r, compaction: { through: f.s.recent(id, 1)[0].seq, limit: 4000, at: 5 } })
  await f.say(id, '压缩后')
  assert.match(f.prompts().at(-1).prompt, /第一个问题/)
  await f.say(id, '再问')
  assert.equal(f.prompts().at(-1).prompt, '再问')
})

test('stop keeps the session, and a failed answer does not', async (t) => {
  const f = setup(t)
  const id = await f.start('antigravity', '第一个问题')
  f.control.hold = new Promise(() => {})
  f.e.action('post', { id, body: '慢慢想' }, { local: true })
  await delay(30)
  f.e.action('stop', { id }, { local: true })
  f.control.hold = null
  await f.idle(id)
  await f.say(id, '换个问题')
  assert.equal(f.log.filter((x) => x.cancel).length, 1)
  assert.equal(f.log.filter((x) => x.open).length, 1)
  assert.equal(f.prompts().at(-1).prompt, '换个问题')
  f.control.fail = 'quota'
  await f.say(id, '会失败')
  assert.equal(f.s.room(id).state, 'paused')
  f.control.fail = null
  f.e.action('resume', { id }, { local: true })
  await f.idle(id)
  assert.equal(f.log.filter((x) => x.open).length, 2)
  assert.match(f.prompts().at(-1).prompt, /第一个问题[\s\S]*会失败/)
})

test('Codex takes a message into the running answer; otherwise it waits its turn', async (t) => {
  const f = setup(t)
  const id = await f.start('codex', '第一个问题')
  let finish
  f.control.hold = new Promise((r) => { finish = r })
  f.e.action('post', { id, body: '写一段' }, { local: true })
  await delay(20)
  f.e.action('post', { id, body: '用英文' }, { local: true })
  await delay(20)
  finish(); f.control.hold = null
  await f.idle(id)
  assert.deepEqual(f.log.filter((x) => x.steer).map((x) => x.steer), ['用英文'])
  assert.equal(f.prompts().length, 2)
  assert(f.s.read(id).find((m) => m.body === '用英文').steered)
  await f.say(id, '下一个')
  assert.equal(f.prompts().at(-1).prompt, '下一个')
  f.control.refuse = true
  f.control.hold = new Promise((r) => { finish = r })
  f.e.action('post', { id, body: '再写' }, { local: true })
  await delay(20)
  f.e.action('post', { id, body: '来晚了' }, { local: true })
  await delay(20)
  finish(); f.control.hold = null
  await f.idle(id); await delay(20); await f.idle(id)
  assert.equal(f.prompts().at(-1).prompt, '来晚了')
})

test('a message joins an answer with write access only under the same access', async (t) => {
  const f = setup(t)
  const id = await f.start('codex', '第一个问题')
  let finish
  f.control.hold = new Promise((r) => { finish = r })
  const full = { access: 'danger-full-access', confirmFull: true }
  f.e.action('post', { id, body: '动手', ...full }, { local: true })
  await delay(20)
  assert.throws(() => f.e.action('post', { id, body: '远程', }, { local: false }), /请先完成/)
  assert.throws(() => f.e.action('post', { id, body: '只读' }, { local: true }), /请先完成/)
  f.e.action('post', { id, body: '顺便改名', ...full }, { local: true })
  await delay(20)
  finish(); f.control.hold = null
  await f.idle(id)
  assert.deepEqual(f.log.filter((x) => x.steer).map((x) => x.steer), ['顺便改名'])
})

test('idle and surplus sessions close, and closing the app closes the rest', async (t) => {
  const f = setup(t, { idleMs: 40, max: 2 })
  for (const q of ['一', '二', '三']) await f.start('antigravity', q)
  assert.equal(f.sessions.size(), 2)
  await delay(90)
  assert.equal(f.sessions.size(), 0)
  assert.equal(f.log.filter((x) => x.close).length, 3)
})

// A stand-in CLI whose resumed sessions come back in the default mode, as the
// real one does. Every prompt must run in the read-only mode.
const fake = (sdk, log) => `#!${process.execPath}
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(sdk)}
import { Readable, Writable } from 'node:stream'
import { appendFileSync } from 'node:fs'
const log = (x) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(x) + '\\n')
log({ argv: process.argv.slice(2) })
if (process.argv[2] !== 'acp') process.exit(0)
const id = '11111111-2222-3333-4444-555555555555'
let mode = 'default'
const modes = () => ({ currentModeId: mode, availableModes: [{ id: 'default', name: 'd' }, { id: 'plan', name: 'p' }] })
new AgentSideConnection((conn) => ({
  initialize: async () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { sessionCapabilities: { resume: {} } } }),
  newSession: async () => ({ sessionId: id, modes: modes() }),
  resumeSession: async ({ sessionId }) => { log({ resume: sessionId }); return { modes: modes() } },
  setSessionMode: async ({ modeId }) => { mode = modeId; return {} },
  authenticate: async () => ({}), cancel: async () => {},
  prompt: async ({ sessionId, prompt }) => {
    log({ prompt: prompt[0].text, mode })
    await conn.sessionUpdate({ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } })
    return { stopReason: 'end_turn', usage: { inputTokens: 100, cachedReadTokens: 900, outputTokens: 5, totalTokens: 1005 } }
  },
}), ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
`
test('a resumed ACP session is read-only again, and one-off sessions are removed by id', (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'okh-acp-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const log = join(home, 'log')
  mkdirSync(join(home, '.local/bin'), { recursive: true })
  const agy = join(home, '.local/bin/agy')
  writeFileSync(agy, fake(pathToFileURL(resolve('node_modules/@agentclientprotocol/sdk/dist/acp.js')).href, log))
  chmodSync(agy, 0o755)
  const at = (f) => JSON.stringify(pathToFileURL(resolve('server/' + f)).href)
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { openAcp } from ${at('acp.mjs')}
    import { answer } from ${at('local.mjs')}
    const cwd = ${JSON.stringify(home)}
    const a = await openAcp('antigravity', { cwd })
    let usage
    await a.prompt({ text: 'one', meter: { start() {}, report: (u) => { usage = u } } }); await a.close()
    if (usage.input !== 1000 || usage.cached !== 900) throw Error('usage ' + JSON.stringify(usage))
    const b = await openAcp('antigravity', { cwd, resume: a.id, mode: a.mode })
    await b.prompt({ text: 'two' }); await b.close()
    await answer('antigravity', 'once', '', AbortSignal.timeout(9000), () => {}, false, '', { cwd })
  `], { env: { ...process.env, HOME: home }, timeout: 20000 })
  const rows = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(rows.filter((r) => r.prompt), ['one', 'two', 'once'].map((prompt) => ({ prompt, mode: 'plan' })))
  assert.equal(rows.filter((r) => r.resume).length, 1)
  const cleaned = rows.filter((r) => r.argv?.[0] === 'conversations')
  assert.deepEqual(cleaned, [{ argv: ['conversations', 'clean', '--yes', '11111111-2222-3333-4444-555555555555'] }])
})

test('the state request waits for a change, and own sessions stay out of project history', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-state-')))
  const s = database(root)
  s.set('own-session:antigravity:mine', true)
  const rows = [{ source: 'antigravity', id: 'mine' }, { source: 'antigravity', id: 'theirs' }]
  const app = web(s, root, {
    load: async () => ({ agents, projects: [] }),
    historyList: async () => ({ items: rows }),
    accounts: null, gemini: null, clients: [], shared: null, probe: async () => null,
  })
  t.after(() => { app.server.close(); app.server.closeAllConnections(); s.db.close(); rmSync(root, { recursive: true, force: true }) })
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  await app.refresh()
  s.set('auth:' + hash('me'), { expires: Date.now() + 1e6 })
  const api = async (op, body, signal) => {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/${op}`, {
      method: 'POST', signal, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-okh': '1', cookie: 'okh=me' },
    })
    return res.json()
  }
  const { id: added } = await api('projectAdd', { mode: 'import', path: root })
  if (added) assert.deepEqual((await api('projectThreads', { project: added })).items.map((x) => x.id), ['theirs'])
  assert(added, 'project registered')
  const { revision } = await api('state', {})
  let done = false
  const held = api('state', { revision, wait: true }).then((v) => { done = true; return v })
  await delay(150)
  assert.equal(done, false)
  const at = Date.now()
  s.create({ topic: 'new', members: ['codex'], kind: 'chat' })
  const next = await held
  assert(Date.now() - at < 1000)
  assert.equal(next.rooms.length, 1)
  assert.equal((await api('state', { revision: next.revision })).unchanged, true)
  const gone = new AbortController()
  const left = api('state', { revision: next.revision, wait: true }, gone.signal).catch((e) => e.name)
  setTimeout(() => gone.abort(), 50)
  assert.equal(await left, 'AbortError')
})

function group(f, members = ['antigravity', 'codex']) {
  const { id } = f.e.action('create', { kind: 'meeting', group: true, members, topic: 'Cache design' }, { local: true })
  const talk = async (body, extra) => {
    f.e.action('post', { id, body, ...extra }, { local: true })
    await f.idle(id)
    return f.s.room(id)
  }
  const sent = (member) => f.prompts().filter((x) => x.id.startsWith(member))
  return { id, talk, sent }
}

test('group members keep their own session and get only what the others said', async (t) => {
  const f = setup(t)
  let n = 0
  f.control.reply = () => 'answer-' + ++n + '-end'
  const g = group(f)
  await g.talk('QUESTION-ONE')
  await g.talk('QUESTION-TWO')
  assert.equal(f.log.filter((x) => x.open).length, 2)
  const messages = f.s.read(g.id, 0, 50)
  const own = messages.find((m) => m.author === 'antigravity').body
  const theirs = messages.find((m) => m.author === 'codex').body
  const [first, second] = g.sent('antigravity').map((x) => x.prompt)
  assert.match(first, /群聊成员/)
  assert.match(second, /QUESTION-TWO/)
  assert(second.includes(theirs), 'the other member is quoted')
  assert(!second.includes(own), 'its own answer is already in the session')
  assert(!second.includes('QUESTION-ONE') && !second.includes('群聊成员'))
  assert.equal(f.s.room(g.id).usage.history.session, true)
  assert(second.length < first.length + theirs.length)
  // Neither member answered from the other's session.
  assert.notEqual(f.s.get('session:' + g.id + '#codex').id, f.s.get('session:' + g.id + '#antigravity').id)
})

test('a group member starts over when the group changed or its session failed', async (t) => {
  const f = setup(t)
  const g = group(f)
  await g.talk('first')
  f.control.fail = 'broken'
  await g.talk('second')
  f.control.fail = null
  await g.talk('third')
  const third = g.sent('codex').at(-1).prompt
  assert.match(third, /群聊成员/)
  assert.match(third, /first/)
  assert.match(third, /second/)
  const r = f.s.room(g.id)
  r.topic = 'Another topic'
  f.s.save(r)
  await g.talk('fourth')
  assert.match(g.sent('codex').at(-1).prompt, /Another topic/)
  f.e.action('close', { id: g.id }, { local: true })
  assert.equal(f.s.get('session:' + g.id + '#codex'), null)
  assert(f.log.some((x) => x.close?.startsWith('codex')))
})

test('a report from team work reaches the member again, because it was written outside its session', async (t) => {
  const f = setup(t)
  const g = group(f)
  await g.talk('first')
  const m = f.s.post(f.s.room(g.id), 'codex', 'WORK-REPORT')
  f.s.set('detail:' + m.seq, { phase: 'work', task: 'Edit' })
  await g.talk('second')
  assert.match(g.sent('codex').at(-1).prompt, /WORK-REPORT/)
  assert.match(g.sent('antigravity').at(-1).prompt, /WORK-REPORT/)
})

test('a long group discussion starts a member over only after enough was added, not on every message', async (t) => {
  const f = setup(t)
  f.s.set('usage-settings', { chat: 0, group: 4000 })
  f.control.reply = () => 'long answer with several words. '.repeat(120)
  const g = group(f)
  for (let i = 0; i < 12; i++) await g.talk('question ' + i)
  const prompts = g.sent('codex').map((x) => x.prompt)
  const fresh = prompts.map((text, i) => (text.includes('群聊成员：') ? i : -1)).filter((i) => i >= 0)
  assert.equal(prompts.length, 12)
  // About 1,450 tokens are added per round, and the limit is 4,000.
  assert(fresh.length >= 3 && fresh.length <= 6, fresh.join())
  assert(fresh.every((n, i) => !i || n - fresh[i - 1] > 1), fresh.join())
})

test('each write waits for the user, and an answer reaches only the request it was given for', async (t) => {
  const f = setup(t)
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'okh-project-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const linked = await rememberLocal(f.s, cwd)
  f.projects.push(linked)
  const { id } = f.e.action('create', { kind: 'chat', members: ['dsh'], topic: 't', project: linked.id }, { local: true })
  assert.throws(() => f.e.action('post', { id, body: 'x', access: 'ask' }, { local: false }), /无法切换此权限|仅允许本机/)
  const seen = []
  f.control.wants = async (approve) => {
    seen.push(await approve({ title: 'one' }))
    seen.push(await approve({ title: 'two' }))
    return 'finished'
  }
  f.e.action('post', { id, body: '改一下文件', access: 'ask' }, { local: true })
  const next = async (title) => {
    for (let i = 0; i < 200 && f.e.approvals.current(id)?.title !== title; i++) await delay(5)
    return f.e.approvals.current(id)
  }
  const one = await next('one')
  assert(one.key)
  assert.throws(() => f.e.approvals.decide({ id, key: 'guess', allow: true }), /审批已失效/)
  assert.throws(() => f.e.approvals.decide({ id, key: one.key, allow: 'yes' }), /审批已失效/)
  f.e.approvals.decide({ id, key: one.key, allow: true })
  const two = await next('two')
  assert.throws(() => f.e.approvals.decide({ id, key: one.key, allow: true }), /审批已失效/)
  f.e.approvals.decide({ id, key: two.key, allow: false })
  const r = await f.idle(id)
  assert.deepEqual(seen, ['allow', 'deny'])
  assert.equal(r.usage.access, 'ask')
  assert.equal(r.requestAccess, undefined)
  assert.equal(f.e.approvals.current(id), undefined)
  // The next message is read-only again and never enters the asking session.
  f.control.wants = null
  await f.say(id, '再看看')
  const opened = f.log.filter((x) => x.open)
  assert.deepEqual(opened.map((x) => x.sandbox), ['ask', 'read-only'])
  assert(!f.prompts().at(-1).asks)
  // Stopping while a card is open takes the card away and refuses.
  let outcome
  f.control.wants = async (approve) => { outcome = await approve({ title: 'late' }); throw Error('stopped') }
  f.e.action('post', { id, body: '再改', access: 'ask' }, { local: true })
  await next('late')
  f.e.action('stop', { id }, { local: true })
  await f.idle(id)
  assert.equal(outcome, 'cancelled')
  assert.equal(f.e.approvals.current(id), undefined)
})

test('a DeepSeek session opened with write access by an older version is not reopened', async (t) => {
  const f = setup(t)
  const id = await f.start('dsh', '第一个问题')
  const key = 'session:' + id
  f.s.set(key, { ...f.s.get(key), mode: undefined })
  await f.say(id, '第二个问题')
  const opened = f.log.filter((x) => x.open)
  assert.equal(opened.length, 2)
  assert.equal(opened[1].resume, undefined)
  assert.match(f.prompts()[1].prompt, /第一个问题[\s\S]*第二个问题/)
})
