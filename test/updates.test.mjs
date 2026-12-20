import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { database } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { registerProject, importHistory, syncHistory, orcaRow } from '../server/projects.mjs'
import { visibleThread, visibleTurns } from '../server/codex-history.mjs'
import { desktopAgent, desktopChat } from '../server/grok.mjs'
import { collaboration } from '../server/collaboration.mjs'
import { prepareFiles, readFile } from '../server/files.mjs'
import { estimate, turnMeter } from '../server/usage.mjs'
import { verifySandbox } from '../server/codex.mjs'
import { historyFor } from '../server/context.mjs'

test('package, dependency lock and macOS app share the same release version', () => {
  const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const { version } = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(lock.version, version)
  assert.equal(lock.packages[''].version, version)
  assert.equal(read('mac/Info.plist').match(/CFBundleShortVersionString<\/key>\s*<string>([^<]+)/)?.[1], version)
})

function setup(t, ask, inspectChanges) {
  const path = mkdtempSync(join(tmpdir(), 'okh-check-'))
  const s = database(path)
  t.after(() => {
    s.db.close()
    rmSync(path, { force: true, recursive: true })
  })
  const p = { id: 'project', name: 'Studio', path, repo: 'studio', main: true, branch: 'main' }
  const models = ['A', 'B'].map((id) => ({ id, label: id, efforts: [{ value: 'low' }, { value: 'high' }] }))
  const agents = ['codex', 'antigravity', 'dsh'].map((id) => ({
    id,
    name: id,
    models,
    model: 'A',
    native: true,
  }))
  const e = engine(s, () => ({ projects: [p], agents }), ask || (async () => 'done'), undefined, inspectChanges)
  return { s, p, e, agents }
}
async function until(done) {
  for (let i = 0; i < 200; i++) {
    if (done()) return
    await wait(5)
  }
  assert.fail('timeout')
}
const single = { topic: '计划', kind: 'chat', members: ['codex'] }
test('new project and folder registration distinguish Git, avoid path escapes and overwrites', async (t) => {
  const { p } = setup(t)
  const requests = []
  const register = (...args) => requests.push(args)
  const input = { name: 'demo', path: p.path, mode: 'create' }
  const dir = await registerProject(input, register)
  assert(existsSync(join(dir, '.git', 'HEAD')))
  assert.equal(requests[0].at(-1), 'git')
  await assert.rejects(registerProject(input, register), /同名/)
  await assert.rejects(registerProject({ ...input, name: '../bad' }, register), /名称/)
  await registerProject({ mode: 'import', path: p.path }, register)
  assert.equal(requests[1].at(-1), 'folder')
  assert.equal(requests.length, 2)
})
test('local history enforces exact project, excludes subagents and imports only user and final answer', () => {
  const t = { id: 'abc', source: 'vscode', cwd: '/demo', model: 'GPT' }
  assert(visibleThread(t, t.cwd))
  for (const mod of [
    { cwd: '/demo2' },
    { source: 'exec' },
    { parentThreadId: '1' },
    { ephemeral: true },
    { model: 'Claude' },
  ])
    assert(!visibleThread({ ...t, ...mod }, t.cwd))
  assert.equal(orcaRow({ kind: 'chat', hostId: 'remote' }, {}), null)
  const messages = visibleTurns([
    {
      startedAt: 1000,
      items: [
        {
          type: 'userMessage',
          content: [{ type: 'text', text: '# Files mentioned by the user:\n/file\n## My request:\nhello' }],
        },
        { type: 'reasoning', text: 'hidden' },
        { type: 'agentMessage', phase: 'commentary', text: 'not final' },
        { type: 'agentMessage', phase: 'final_answer', text: 'world' },
      ],
    },
  ])
  assert.deepEqual(
    messages.map((m) => [m.author, m.body]),
    [
      ['me', 'hello'],
      ['codex', 'world'],
    ],
  )
})
test('concurrent imports de-duplicate, retain valid effort, and sync is append-only before local continuation', async (t) => {
  const { s, p, agents } = setup(t)
  const record = {
    title: 'history',
    messages: [{ author: 'me', body: 'one', at: 100 }],
    agent: 'codex',
    model: 'A',
    effort: 'high',
  }
  const read = async () => record
  const get = () => importHistory(s, p, 'codex', 'thread-01', read, false, agents[0])
  const [r1, r2] = await Promise.all([get(), get()])
  assert.equal(r1.id, r2.id)
  const id = r1.id
  assert.equal(s.rooms().length, 1)
  assert.equal(s.room(id).efforts.codex, 'high')
  record.messages.push({ author: 'codex', body: 'two' })
  assert.equal((await syncHistory(s, p, id, read)).added, 1)
  assert.equal((await syncHistory(s, p, id, read)).added, 0)
  record.messages[0].body = 'changed'
  await assert.rejects(syncHistory(s, p, id, read), /分歧/)
  s.post(s.room(id), 'me', 'three')
  await assert.rejects(syncHistory(s, p, id, read), /续写/)
  assert.deepEqual(
    s.read(id).map((m) => m.body),
    ['one', 'two', 'three'],
  )
})
test('access is local and confirmed per message, never inherited or used by other agents', async (t) => {
  const calls = []
  const { s, e } = setup(t, async (...args) => {
    calls.push(args)
    return 'answer'
  })
  const full = {
    ...single,
    body: 'test',
    access: 'danger-full-access',
    confirmFull: true,
    models: { codex: 'B' },
    efforts: { codex: 'high' },
  }
  assert.throws(() => e.action('create', full), /权限/)
  assert.throws(() => e.action('create', { ...full, confirmFull: false }, { local: true }), /确认/)
  assert.throws(() => e.action('create', { ...full, members: ['antigravity'] }, { local: true }), /权限/)
  assert.throws(() => e.action('create', { ...full, kind: 'meeting' }, { local: true }), /权限/)
  assert.throws(() => e.action('create', { ...full, access: 'workspace-write' }, { local: true }), /关联项目/)
  assert.equal(s.rooms().length, 0)
  const { id } = e.action('create', full, { local: true })
  assert.throws(() => e.action('post', { id, body: 'while pending' }), /完成或取消/)
  await until(() => !e.running.size)
  assert.equal(calls[0][2], 'B')
  assert.equal(calls[0][6], 'high')
  assert.equal(calls[0][7].sandbox, 'danger-full-access')
  assert(!s.room(id).requestAccess)
  assert.throws(() => e.action('model', { id, member: 'codex', model: 'B', effort: 'unknown' }), /强度/)
  e.action('model', { id, member: 'codex', model: 'A', effort: 'low' })
  e.action('post', { id, body: 'next' })
  await until(() => !e.running.size)
  assert.equal(calls[1][7].sandbox, 'read-only')
  assert.equal(calls[1][6], 'low')
  assert.match(calls[1][1], /test/)
})
test('direct writable Codex stores a collapsible worktree change summary on its reply', async (t) => {
  const changes = {
    git: true,
    count: 2,
    files: [
      { state: 'M', path: 'src/app.js' },
      { state: '?', path: 'notes.txt' },
    ],
    stat: ' src/app.js | 3 ++-\n 1 file changed, 2 insertions(+), 1 deletion(-)',
  }
  const { s, p, e } = setup(t, async () => '完成', async () => changes)
  const { id } = e.action(
    'create',
    { ...single, project: p.id, body: '修改项目', access: 'workspace-write', confirmWrite: true },
    { local: true },
  )
  await until(() => !e.running.size)
  const reply = s.read(id).at(-1)
  assert.equal(reply.changes.count, 2)
  assert.deepEqual(reply.changes.files.map((f) => f.path), ['src/app.js', 'notes.txt'])
})
test('Codex sandbox check fails closed when settings or folder differ', (t) => {
  const { p } = setup(t)
  const session = {
    approvalPolicy: 'never',
    cwd: p.path,
    sandbox: { type: 'readOnly', networkAccess: false },
  }
  verifySandbox(session, 'read-only', p.path)
  assert.throws(() => verifySandbox(session, 'workspace-write', p.path))
  assert.throws(() => verifySandbox({ ...session, cwd: tmpdir() }, 'read-only', p.path))
  assert.throws(() =>
    verifySandbox({ ...session, sandbox: { type: 'readOnly', networkAccess: true } }, 'read-only', p.path),
  )
})
test('permission is rechecked after a failed high access turn and on recovery', async (t) => {
  const { s, e } = setup(t, async () => {
    throw Error('interrupted')
  })
  const { id } = e.action(
    'create',
    { ...single, body: 'test', access: 'danger-full-access', confirmFull: true },
    { local: true },
  )
  await until(() => !e.running.size)
  assert.equal(s.room(id).state, 'paused')
  assert.throws(() => e.action('resume', { id }, { local: true }), /重新确认/)
  assert.throws(() => e.action('resume', { id, confirmFull: true }), /重新确认/)
  e.action('stop', { id })
  assert(!s.room(id).requestAccess)
})
test('long context preserves goal, marked item and latest change while keeping the full transcript', (t) => {
  const { s, e } = setup(t)
  const r = s.create(single)
  s.post(r, 'me', 'goal-alpha')
  const marker = s.post(r, 'codex', 'decision')
  for (let i = 0; i < 170; i++) s.post(r, 'codex', 'a'.repeat(600))
  const focus = s.post(r, 'me', 'highlight-delta')
  for (let i = 0; i < 250; i++) s.post(r, 'codex', 'x'.repeat(500))
  s.post(r, 'me', 'last-omega')
  const before = s.post(r, 'me', 'pending').seq
  e.action('contextPin', { id: r.id, seq: focus.seq })
  const h = historyFor(s, s.room(r.id), before, 7200)
  assert(h.partial)
  assert.equal(h.total, 424)
  assert.match(h.text, /goal-alpha[\s\S]*highlight-delta[\s\S]*last-omega/)
  assert(!h.text.includes('pending'))
  assert.equal(s.read(r.id).length, 425)
  assert.throws(() => e.action('contextPin', { id: r.id, seq: marker.seq + 9999 }), /找不到/)
})
test('attachments validate bytes and size, scope retrieval and preserve metadata without echoing bodies', async (t) => {
  const asks = []
  const { e, s } = setup(t, async (...args) => {
    asks.push(args)
    return 'ok'
  })
  const data = Buffer.from('question: 42').toString('base64')
  const doc = { name: 'read.md', data }
  const img = {
    name: 'dot.png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  }
  const files = await prepareFiles([img, doc])
  assert.equal(files[0].type, 'image/png')
  for (const invalid of [
    [{ ...doc, name: '../doc' }],
    [{ ...doc, name: 'image.png' }],
    [{ ...doc, data: '???' }],
    [{ name: 'big', data: 'x'.repeat(12000000) }],
    Array(7).fill(doc),
  ])
    await assert.rejects(prepareFiles(invalid))
  assert.throws(() => e.action('create', { ...single, members: ['dsh'], body: 'read' }, { files }), /图片/)
  const { id } = e.action('create', { ...single, body: 'please read' }, { files })
  await until(() => !e.running.size)
  const message = s.read(id)[0]
  assert.equal(message.body, 'please read')
  assert.equal(message.files.length, 2)
  assert(!JSON.stringify(message).includes(data))
  const photo = message.files[0]
  assert.equal(readFile(s, id, photo.id).data, img.data)
  assert.throws(() => readFile(s, 'other', photo.id))
  assert.match(asks[0][1], /question: 42/)
  assert.equal(asks[0][7].images[0].data, img.data)
  e.action('post', { id, body: 'more' })
  await until(() => !e.running.size)
  assert.match(asks[1][1], /question: 42/)
  assert.equal(asks[1][7].images.length, 0)
})
test('usage reports actual token counts, approximate fallback, streamed rate and buffered tail', () => {
  let t = 100
  const u = turnMeter({ now: () => t })
  u.prompt('test')
  t = 1100
  u.delta('x')
  t = 3100
  u.delta('y')
  u.report({ source: 'ACP', input: 100, output: 400, used: 500, window: 10000, cached: 80 })
  const stats = u.finish('ok')
  assert.equal(stats.ttftMs, 1000)
  assert.equal(stats.tps, 200)
  assert.equal(stats.wholeTps, 133.3)
  assert.equal(stats.used, 500)
  assert.equal(stats.window, 10000)
  assert(!stats.estimatedOutput && !stats.estimatedUsed)
  const slow = turnMeter({ now: () => t })
  t += 40000
  slow.delta('one')
  t += 1000
  slow.delta('two')
  slow.report({ output: 820 })
  const last = slow.finish('done')
  assert.equal(last.tpsMode, 'whole')
  assert.equal(last.tps, 20)
  assert(!last.window)
  assert(last.estimatedUsed)
  assert(estimate('<|endoftext|>') > 0)
})
test('Grok Bot waits for the same window after a timeout and never repeats the send', async (t) => {
  const { s } = setup(t)
  const member = desktopAgent('Example Bot')
  const r = s.create({ ...single, members: [member.id] })
  const calls = []
  const send = desktopChat(s, async (req, _signal, before) => {
    calls.push(req)
    if (req.action === 'send') {
      before(['old'])
      return { error: 'timeout' }
    }
    return { answer: 'delivered' }
  })
  const signal = new AbortController().signal
  await assert.rejects(send(r, member, 'original', signal), /回复/)
  await assert.rejects(send(r, desktopAgent('different'), 'no', signal), /发送状态/)
  assert.equal(await send(r, member, 'next', signal), 'delivered')
  assert.deepEqual(
    calls.map((c) => [c.action, c.text]),
    [
      ['send', 'original'],
      ['read', 'original'],
    ],
  )
  assert.deepEqual(calls[1].before, ['old'])
})
test('Orca parallel launch requires confirmation and joins verified chat and worker results once', async (t) => {
  const summaries = []
  const { s, p, e } = setup(t, async (_id, prompt) => {
    summaries.push(prompt)
    return 'both done'
  })
  const r = s.create({ ...single, project: p.id })
  let runs = 0
  const efforts = []
  const ops = {
    prepareRun: async () => ({ from: 'host', runId: 'run' + ++runs }),
    prepareTask: async (_, t) => ({ taskId: 'ref-' + t.id }),
    startIsolatedChat: async (task) => {
      efforts.push(task.effort)
      return { workspace: 'w1', session: 'session', requestId: 'job' }
    },
    dispatch: async (_, task) => {
      efforts.push(task.effort)
      return { workspace: 'w2', dispatchId: 'dispatch' }
    },
    report: async () => ({ state: 'completed', receipt: 'worker_done', result: 'verified-worker' }),
    reportChat: async () => ({ state: 'completed', receipt: 'chat', result: 'verified-chat' }),
  }
  const jobs = collaboration(s, e, ops)
  t.after(() => jobs.close())
  const req = {
    id: r.id,
    key: 'first',
    leader: 'codex',
    items: [
      { method: 'chat', target: 'codex', title: 'first', spec: 'a', model: 'A', effort: 'high' },
      { method: 'worker', target: 'dsh', title: 'second', spec: 'b', model: 'B', effort: 'low' },
    ],
  }
  assert.throws(() => jobs.batch(req), /确认/)
  assert.equal(s.list('task:').length, 0)
  const batch = jobs.batch({ ...req, confirm: true })
  assert.equal(jobs.batch({ ...req, confirm: true }).id, batch.id)
  await until(() => batch.tasks.every((id) => s.task(id).state === 'dispatched'))
  assert.equal(runs, 1)
  assert.deepEqual(efforts.sort(), ['high', 'low'])
  assert.equal(new Set(batch.tasks.map((id) => s.task(id).workspace)).size, 2)
  await Promise.all(batch.tasks.map((id) => jobs.observe(id)))
  await until(() => jobs.group(batch.id).state === 'completed')
  assert.equal(summaries.length, 1)
  assert(summaries[0].includes('verified-chat') && summaries[0].includes('verified-worker'))
  assert.equal(s.room(r.id).digest, 'both done')
})
