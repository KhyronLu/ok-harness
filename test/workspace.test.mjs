import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  existsSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { database } from '../server/store.mjs'
import { rememberLocal, importHistory, syncHistory } from '../server/projects.mjs'
import { historyFollower } from '../server/follow.mjs'
import { readCodex } from '../server/codex-history.mjs'
import { desktopIndex, listDesktop, readDesktop, desktopActivity, recentAntigravity } from '../server/desktop-history.mjs'
import { desktopNew } from '../server/desktop-new.mjs'
import { branches, switchBranch } from '../server/branches.mjs'
import { projectPreview } from '../server/preview.mjs'
import { engine } from '../server/engine.mjs'
import { readQuotes } from '../server/quotes.mjs'
import { cleanEnv } from '../server/runtime.mjs'

const setup = async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'okh-reader-')))
  const s = database(join(home, 'state'))
  const root = join(home, 'Research & Design')
  mkdirSync(root)
  const p = await rememberLocal(s, root)
  t.after(() => {
    s.db.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { s, p, root, home }
}
const make = (...args) => {
  const path = join(...args)
  mkdirSync(path, { recursive: true })
  return path
}
const lines = (path, objects) =>
  writeFileSync(path, objects.map((row) => JSON.stringify(row)).join('\n') + '\n')
const field = (k, value) => {
  const text = Buffer.from(value)
  const size = text.length
  assert(size < 16384)
  return Buffer.concat([
    Buffer.from([k * 8 + 2, ...(size < 128 ? [size] : [(size & 127) | 128, size >> 7])]),
    text,
  ])
}
test('Antigravity matches encoded workspace URIs exactly, skips metadata, internal prompts, tools and failed turns', async (t) => {
  const { p, s, root, home } = await setup(t)
  const dbroot = make(home, '.gemini', 'antigravity', 'conversations')
  const url = pathToFileURL(root).href.replace('&', '%26')
  const valid = []
  for (const [i, metadata] of [
    field(7, url),
    field(1, field(1, url.replace('%26', '&'))),
    field(7, url + '-unrelated'),
    field(15, url), // plain text containing a URI is not a project match
    Buffer.from([58, 250, 255]),
  ].entries()) {
    const id = randomUUID()
    const file = join(dbroot, id + '.db')
    const db = new DatabaseSync(file)
    db.exec('CREATE TABLE trajectory_metadata_blob(data blob); CREATE TABLE gen_metadata(idx integer, data blob)')
    const model = Buffer.from('gemini-4-neon-high')
    db.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(field(3, Buffer.concat([Buffer.from([226,1,model.length]), model])))
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(metadata)
    db.close()
    if (i < 2) valid.push([file, readFileSync(file)])
    const logs = make(home, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs')
    const user = {
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      status: 'DONE',
      content: '<USER_REQUEST>First question</USER_REQUEST><ADDITIONAL_METADATA>hidden</ADDITIONAL_METADATA>',
    }
    const reply = {
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      status: 'DONE',
      content: 'Answer',
      thinking: 'hidden',
    }
    lines(join(logs, 'transcript_full.jsonl'), [
      user,
      { ...user, source: 'SYSTEM' },
      {
        ...reply,
        content: 'checking',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', private: 'hidden' } }],
      },
      { ...reply, status: 'ERROR' },
      reply,
    ])
  }
  const records = await listDesktop('antigravity', p, false, home)
  const scan = await desktopIndex('antigravity', false, home)
  assert.deepEqual(
    scan.rows
      .filter((t) => t.path === p.path)
      .map((t) => t.id)
      .sort(),
    records.map((t) => t.id).sort(),
  )
  assert.equal(records.length, 2)
  assert.equal((await listDesktop('antigravity', p, true, home)).length, 0)
  assert.equal(records[0].title, 'First question')
  assert(!JSON.stringify(records).includes(home))
  const read = (p, id, archived) => readDesktop('antigravity', p, id, archived, home)
  await assert.rejects(read({ ...p, path: root + '-no' }, records[0].id, false))
  const { id } = await importHistory(s, p, 'antigravity', records[0].id, read)
  assert.equal(s.room(id).origin.model, 'gemini-4-neon')
  assert.equal(s.room(id).origin.effort, 'high')
  assert.deepEqual(
    s.read(id).map((m) => [m.author, m.body]),
    [
      ['me', 'First question'],
      ['antigravity', 'Answer'],
    ],
  )
  const activity = await desktopActivity(p, records[0], s.read(id)[1], home)
  assert.equal(activity.steps[0].text, 'checking')
  assert.equal(activity.steps[1].label, 'npm test')
  assert.equal(activity.steps[1].state, 'unknown')
  assert.doesNotMatch(JSON.stringify(activity), /hidden/)
  assert.equal((await syncHistory(s, p, id, read)).added, 0)
  for (const [file, original] of valid) {
    assert.deepEqual(readFileSync(file), original)
    assert(!existsSync(file + '-shm'))
  }
})
test('Antigravity CLI sessions started by OK Harness group chats stay out of project history', async (t) => {
  const { p, root, home } = await setup(t)
  const url = pathToFileURL(root).href
  const add = (app, request) => {
    const id = randomUUID()
    const db = new DatabaseSync(join(make(home, '.gemini', app, 'conversations'), id + '.db'))
    db.exec('CREATE TABLE trajectory_metadata_blob(data blob)')
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(field(7, url))
    db.close()
    lines(join(make(home, '.gemini', app, 'brain', id, '.system_generated', 'logs'), 'transcript_full.jsonl'), [
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: '<USER_REQUEST>' + request + '</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'Answer' },
    ])
  }
  add('antigravity-cli', '/plan 你是 Antigravity (antigravity)。你在用户组建的 AI 团队里按已确认的分工工作。')
  add('antigravity-cli', '你是 审查员 (local:reviewer)。群聊成员：{}')
  add('antigravity-cli', '/plan 帮我看看 todo.mjs')
  add('antigravity', '你是 Antigravity (antigravity)。这是用户在桌面应用里自己写的开头')
  const titles = (await listDesktop('antigravity', p, false, home)).map((r) => r.title).sort()
  assert.equal(titles.length, 2)
  assert.match(titles.join('\n'), /帮我看看 todo\.mjs/)
  assert.match(titles.join('\n'), /桌面应用里自己写的开头/)
})
test('Claude Desktop Code index resolves copied ancestors and compaction without children, sidechains or a live Claude agent', async (t) => {
  const { s, p, root, home } = await setup(t)
  const metadata = make(
    home,
    'Library',
    'Application Support',
    'Claude',
    'claude-code-sessions',
    randomUUID(),
    randomUUID(),
  )
  const cwd = make(root, 'worktrees', 'my-change')
  const cli = randomUUID(),
    older = randomUUID(),
    sessionId = 'local_' + randomUUID()
  const entry = {
    sessionId,
    cliSessionId: cli,
    cwd,
    originCwd: root,
    title: 'Notes',
    isArchived: false,
    lastActivityAt: 10000000,
  }
  writeFileSync(join(metadata, sessionId + '.json'), JSON.stringify(entry))
  const log = join(make(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-')), cli + '.jsonl')
  const row = (type, content, extra = {}) => ({
    uuid: randomUUID(),
    type,
    message: { role: type, content },
    sessionId: cli,
    cwd,
    ...extra,
  })
  const a = row('user', 'plan', { sessionId: older })
  const b = row(
    'assistant',
    [
      { type: 'thinking', thinking: 'hidden' },
      { type: 'text', text: 'first' },
      { type: 'tool_use', id: 'internal-ref', name: 'Bash', input: { command: 'git status' } },
    ],
    { sessionId: older, parentUuid: a.uuid },
  )
  const c = row('system', '', { logicalParentUuid: b.uuid })
  const d = row('user', [{ type: 'tool_result', tool_use_id: 'internal-ref', content: 'hidden' }], {
    parentUuid: c.uuid,
  })
  const e = row('user', 'different branch', { parentUuid: c.uuid })
  const f = row('assistant', 'latest', { parentUuid: d.uuid })
  const g = row('user', 'task', { parentUuid: f.uuid, isMeta: true })
  const child = row('assistant', 'private', { parentUuid: g.uuid, isSidechain: true })
  lines(log, [a, b, c, d, e, f, g, child])
  const read = (p, id, archived) => readDesktop('claude', p, id, archived, home)
  assert.equal((await listDesktop('claude', { ...p, path: root + '-other' }, false, home)).length, 0)
  assert.equal((await listDesktop('claude', p, true, home)).length, 0)
  const list = await listDesktop('claude', p, false, home)
  assert.equal(list.length, 1)
  assert(!JSON.stringify(list).includes(cli))
  assert.deepEqual((await desktopIndex('claude', false, home)).rows, [
    { source: 'claude', id: list[0].id, path: root, archived: false },
  ])
  const { id } = await importHistory(s, p, 'claude', list[0].id, read)
  assert.deepEqual(
    s.read(id).map((m) => m.body),
    ['plan', 'first', 'latest'],
  )
  const trace = await desktopActivity(p, list[0], s.read(id).at(-1), home)
  assert.equal(trace.steps[0].state, 'completed')
  assert.equal(trace.steps[0].label, 'git status')
  assert.doesNotMatch(JSON.stringify(trace), /hidden|internal-ref|private|different branch/)
  const run = engine(s, () => ({
    agents: [{ id: 'codex', name: 'Codex', model: 'a', models: [{ id: 'a' }] }],
    projects: [p],
  }))
  assert.throws(() => run.action('post', { id, body: 'hello' }), /选择接续成员/)
  assert.deepEqual(s.room(id).members, ['claude-history'])
  run.action('handoff', { id, from: 'claude-history', member: 'codex' }, { local: true })
  assert.deepEqual(s.room(id).members, ['codex'])
  run.action('undoHandoff', { id }, { local: true })
  lines(log, [a, b, c, d, e, f, g, child, row('user', 'more', { parentUuid: g.uuid })])
  assert.equal((await syncHistory(s, p, id, read)).added, 1)
  assert.equal(s.read(id).length, 4)
  lines(log, [a, b])
  assert.deepEqual(
    (await read(p, list[0].id, false)).messages.map((m) => m.body),
    ['plan', 'first'],
  )
  await assert.rejects(syncHistory(s, p, id, read), /分歧/)
  assert.equal(s.read(id).length, 4)
})
test('references can address the current room or the direct side parent, never an arbitrary room', async (t) => {
  const { s } = await setup(t)
  const parent = s.create({ kind: 'chat', topic: 'main', members: ['codex'] })
  const child = s.create({ kind: 'chat', topic: 'side', members: ['codex'] })
  child.sideOf = parent.id
  const m = s.post(parent, 'me', 'A reference')
  const other = s.post(child, 'me', 'side')
  const quote = { text: 'reference', comment: 'explain', seq: m.seq }
  assert.deepEqual(readQuotes(s, child, [quote]), [quote])
  assert.throws(() => readQuotes(s, parent, [{ ...quote, seq: other.seq }]), /当前对话/)
  assert.throws(() => readQuotes(s, parent, Array(7).fill(quote)))
  assert.throws(() => readQuotes(s, parent, [{ text: 'x'.repeat(11990), comment: 'y'.repeat(12) }]))
})

test('preview is scoped to a stored message, trusted directory and safe file type', async (t) => {
  const { s, p, root, home } = await setup(t)
  const room = s.create({ topic: 'Preview', members: ['codex'], kind: 'chat', project: p.id })
  const file = join(root, 'plan v1.md')
  writeFileSync(file, '**hello**')
  writeFileSync(join(root, 'auth.json'), 'sensitive')
  writeFileSync(join(root, '.env.txt'), 'sensitive')
  writeFileSync(join(home, 'outside.md'), 'sensitive')
  writeFileSync(join(root, 'tool.app'), 'sensitive')
  symlinkSync(join(home, 'outside.md'), join(root, 'link.md'))
  const hrefs = [
    'plan%20v1.md',
    pathToFileURL(file).href,
    'auth.json',
    '.env.txt',
    '../outside.md',
    '%2e%2e%2foutside.md',
    'tool.app',
    'link.md',
    join(home, 'outside.md'),
  ]
  const m = s.post(room, 'codex', hrefs.map((href) => '[Open](<' + href + '>)').join(' · '))
  const preview = (href, seq = m.seq) => projectPreview(s, p, { id: room.id, seq, href }, join(home, 'vis'))
  assert.equal((await preview('plan%20v1.md#goal')).text, '**hello**')
  assert.equal((await preview(pathToFileURL(file).href)).type, 'text/plain')
  for (const href of hrefs.slice(2)) await assert.rejects(preview(href))
  await assert.rejects(preview('plan%20v1.md', m.seq + 1))
  writeFileSync(join(root, 'other.md'), 'not in conversation')
  await assert.rejects(preview('other.md'))
})
test('branch switching blocks dirty, occupied, stale, busy and unconfirmed changes; ignores hooks and remote guesses', async (t) => {
  const { s, p, root, home } = await setup(t)
  assert.equal((await branches(s, p)).git, false)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@localhost',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' },
    ).trim()
  git('init', '-b', 'main', '--template=')
  writeFileSync(join(root, 'notes.md'), 'one')
  git('add', 'notes.md')
  git('commit', '-m', 'initial')
  git('branch', 'feature/a')
  git('worktree', 'add', '-b', 'other', join(home, 'occupied'))
  git('update-ref', 'refs/remotes/test/remote', 'HEAD')
  const result = await branches(s, p)
  assert.equal(result.current, 'main')
  assert.equal(result.local.length, 3)
  assert.equal(result.local.find((b) => b.name === 'other').inUse, true)
  assert.deepEqual(result.remote, ['test/remote'])
  const args = {
    current: 'main',
    revision: result.revision,
    oid: result.revision,
    name: 'feature/a',
    confirm: true,
  }
  for (const values of [
    { confirm: false },
    { revision: 'stale' },
    { name: 'other' },
    { name: 'test/remote' },
    { oid: 'changed' },
    { name: '-f' },
  ])
    await assert.rejects(switchBranch(s, p, { ...args, ...values }))
  await assert.rejects(
    switchBranch(s, p, args, () => false),
    /仍有回复/,
  )
  writeFileSync(join(root, 'notes.md'), 'dirty')
  await assert.rejects(switchBranch(s, p, args), /未提交/)
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), 'dirty')
  writeFileSync(join(root, 'notes.md'), 'one')
  const hooks = make(root, '.git', 'hooks')
  writeFileSync(join(hooks, 'post-checkout'), '#!/bin/sh\ntouch ran-hook\n', { mode: 0o755 })
  assert.equal((await switchBranch(s, p, args)).current, 'feature/a')
  assert.equal(git('branch', '--show-current'), 'feature/a')
  assert(!existsSync(join(root, 'ran-hook')))
})

test('Antigravity No Project recovers one desktop receipt without a workspace and stays isolated', async (t) => {
  const { s, home, p } = await setup(t)
  const folder = make(home, '.gemini', 'antigravity', 'conversations')
  const outside = Buffer.concat([Buffer.from([146, 1, 18]), Buffer.from('outside-of-project')])
  const source = 'antigravity', body = 'Desktop receipt', key = randomUUID()
  const list = (_, since) => recentAntigravity(since, home)
  const history = (project, _, id) => readDesktop(source, project, id, false, home, true)
  let clicks = 0
  const start = desktopNew(s, {}, [source], {
    control: async () => { clicks++; return 'sent' }, list, history,
  })
  assert.equal((await start({ source, body, key })).waiting, true)
  const uuid = randomUUID()
  const db = new DatabaseSync(join(folder, uuid + '.db'))
  t.after(() => db.close())
  db.exec('CREATE TABLE trajectory_metadata_blob(data blob)')
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(outside)
  const path = join(make(home, '.gemini', source, 'brain', uuid, '.system_generated', 'logs'), 'transcript.jsonl')
  lines(path, [{ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: body }])
  const { id } = await start({ source, body, key, checkOnly: true })
  assert.equal(clicks, 1)
  const room = s.room(id)
  const project = s.get('client-root:' + room.project).linked
  assert.equal(project.outside, room.origin.id)
  assert.equal((await history(project, source, room.origin.id)).native.uuid, uuid)
  assert.equal((await desktopIndex(source, false, home)).rows.length, 0)
  await assert.rejects(history(p, source, room.origin.id))
  await assert.rejects(history({ ...project, outside: randomUUID() }, source, room.origin.id))
  for (const data of [field(2, 'unknown'), Buffer.concat([outside, field(7, pathToFileURL(p.path).href)]), field(7, pathToFileURL(p.path).href)]) {
    db.prepare('UPDATE trajectory_metadata_blob SET data=?').run(data)
    await assert.rejects(history(project, source, room.origin.id))
  }
})

test('live Antigravity observes appends, partial writes and calls following intermediate replies', async (t) => {
  const { s, p, home, root } = await setup(t)
  const dir = make(home, '.gemini', 'antigravity', 'conversations')
  const uuid = randomUUID()
  const db = new DatabaseSync(join(dir, uuid + '.db'))
  db.exec('CREATE TABLE trajectory_metadata_blob(data blob)')
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(field(7, pathToFileURL(root).href))
  db.close()
  const path = join(
    make(home, '.gemini', 'antigravity', 'brain', uuid, '.system_generated', 'logs'),
    'transcript_full.jsonl',
  )
  lines(path, [{ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'Review files' }])
  const [item] = await listDesktop('antigravity', p, false, home)
  const read = (p, id, live) => readDesktop('antigravity', p, id, false, home, live)
  const { id } = await importHistory(s, p, 'antigravity', item.id, (p, key) => read(p, key, false))
  let now = 0,
    reads = 0
  const follow = historyFollower(
    s,
    (p, o) => {
      reads++
      return read(p, o.id, true)
    },
    () => (now += 1600),
  )
  const [a, b] = await Promise.all([follow(p, id), follow(p, id)])
  assert.equal(a.pending, true)
  assert.equal(a.version, b.version)
  assert.equal((await follow(p, id, a.version)).unchanged, true)
  assert.equal(reads, 1)
  const plain = {
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    source: 'MODEL',
    content: 'intermediate',
    thinking: 'never-show',
  }
  const tool = {
    ...plain,
    content: 'check tests',
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', other: 'never-show' } }],
  }
  const push = (row) => appendFileSync(path, JSON.stringify(row) + '\n')
  appendFileSync(path, JSON.stringify(tool).slice(0, 48))
  assert((await follow(p, id, a.version)).unchanged)
  appendFileSync(path, JSON.stringify(tool).slice(48) + '\n')
  const c = await follow(p, id, a.version)
  assert.equal(c.activity.steps[1].label, 'npm test')
  assert.equal(c.activity.steps[1].state, 'unknown')
  assert.equal(s.read(id).length, 1)
  assert.doesNotMatch(JSON.stringify(c), /never-show|\.jsonl|\.gemini/)
  push(plain)
  push({ ...tool, content: 'next step' })
  const d = await follow(p, id, c.version)
  assert.equal(d.activity.steps[0].text, 'check tests')
  assert.equal(d.trailing.steps[0].text, 'next step')
  assert(d.pending)
  push({ ...plain, content: 'final' })
  const e = await follow(p, id, d.version)
  assert.equal(e.pending, false)
  assert.equal(e.trailing, undefined)
  assert.equal(e.activity.steps[0].text, 'next step')
  assert.deepEqual(
    s.read(id).map((m) => m.body),
    ['Review files', 'intermediate', 'final'],
  )
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM usage_events').get().n, 0)
  await assert.rejects(follow({ ...p, id: 'invalid' }, id))
  lines(path, [{ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'rewritten' }])
  await assert.rejects(follow(p, id), /分歧/)
  assert.equal(s.read(id).length, 3)
})

test('Codex follows a desktop turn reported as interrupted without resuming or forwarding private fields', async (t) => {
  const { s, p } = await setup(t)
  const thread = 'thread-one'
  const ask = { type: 'userMessage', content: [{ type: 'text', text: 'question' }] }
  const turn = { id: 'turn', status: 'interrupted', items: [ask], startedAt: 123 }
  const cmd = {
    id: 'cmd',
    type: 'commandExecution',
    command: 'git diff --stat',
    status: 'inProgress',
    aggregatedOutput: 'private-output',
  }
  const events = [
    { type: 'reasoning', text: 'private-analysis' },
    { type: 'agentMessage', phase: 'commentary', text: 'working' },
    cmd,
  ]
  const run = (fn) =>
    fn(async (method, args) => {
      if (method === 'thread/list') return { data: [{ id: thread, cwd: p.path, source: 'cli' }] }
      assert.equal(args.threadId, thread)
      if (method === 'thread/turns/list') return { data: [turn] }
      assert.equal(method, 'thread/items/list')
      assert.equal(args.deferOutput.commandExecution, true)
      assert(args.deferImages)
      const ordered = args.sortDirection === 'desc' ? events.toReversed() : events
      return { data: ordered.map((item) => ({ turnId: turn.id, item })) }
    })
  const read = (info) => readCodex(p, thread, false, info, run)
  const { id } = await importHistory(s, p, 'codex', thread, () => read())
  let clock = 0
  const follow = historyFollower(
    s,
    (_, o, info) => read(info),
    () => (clock += 1500),
  )
  const a = await follow(p, id)
  assert.equal(a.activity.steps[0].text, 'working')
  assert.equal(a.activity.steps[1].label, 'git diff --stat')
  assert.equal(a.activity.steps[1].state, 'running')
  assert.doesNotMatch(JSON.stringify(a), /private-/)
  cmd.status = 'completed'
  cmd.exitCode = 0
  const b = await follow(p, id, a.version)
  assert.equal(b.activity.steps[1].state, 'completed')
  assert((await follow(p, id, b.version)).unchanged)
  turn.items.push({ type: 'agentMessage', phase: 'final_answer', text: 'finished' })
  const c = await follow(p, id, b.version)
  assert(!c.pending)
  assert.equal(c.activity.steps[0].text, 'working')
  assert.deepEqual(
    s.read(id).map((m) => m.body),
    ['question', 'finished'],
  )
  assert((await follow(p, id, c.version)).unchanged)
  const blocked = historyFollower(s, async () => {
    s.post(s.room(id), 'me', 'local branch')
    return { messages: [...visible(), { author: 'codex', body: 'foreign' }] }
  })
  function visible() {
    return [
      { author: 'me', body: 'question' },
      { author: 'codex', body: 'finished' },
    ]
  }
  await assert.rejects(blocked(p, id), /续写/)
  await assert.rejects(follow(p, id), /续写/)
  assert.deepEqual(
    s.read(id).map((m) => m.body),
    ['question', 'finished', 'local branch'],
  )
})

test('capped Codex pages require verified overlap, and archives are never polled', async (t) => {
  const { s, p } = await setup(t)
  const turns = ['one', 'two', 'three', 'four', 'five'].map((body, i) => ({
    author: i % 2 ? 'codex' : 'me',
    body,
    at: 100 + i,
  }))
  const read = async () => ({ agent: 'codex', title: 'Capped', limited: true, messages: turns.slice(0, 4) })
  const { id } = await importHistory(s, p, 'codex', 'long-thread', read)
  const next = async () => ({ limited: true, messages: turns.slice(2) })
  assert.equal((await syncHistory(s, p, id, next)).added, 1)
  assert.equal((await syncHistory(s, p, id, next)).added, 0)
  assert.deepEqual(
    s.read(id).map((m) => m.body),
    turns.map((m) => m.body),
  )
  turns[3].at = 201
  await assert.rejects(syncHistory(s, p, id, next), /分歧/)
  const archive = await importHistory(
    s,
    p,
    'codex',
    'archived-1',
    async () => ({ ...(await read()), archived: true }),
    true,
  )
  await assert.rejects(historyFollower(s, () => assert.fail())(p, archive.id), /未归档/)
})

test('Codex keeps earlier published answers only when paginated same-turn items prove the prefix', async (t) => {
  const { s, p } = await setup(t)
  const thread = randomUUID()
  const question = (startedAtMs, text) => ({ type: 'userMessage', startedAtMs, content: [{ type: 'text', text }] })
  const answer = (startedAtMs, text) => ({ type: 'agentMessage', phase: 'final_answer', startedAtMs, text })
  const first = question(1001, 'one'), last = answer(1002, 'first answer')
  const rows = [first, last, question(1003, 'two'), answer(1004, 'second answer')]
  const turn = { id: 'turn', status: 'completed', items: [first, last] }
  let wrong = true
  const run = (fn) => fn(async (method, args) => {
    if (method === 'thread/list') return { data: [{ id: thread, cwd: p.path, source: 'vscode' }] }
    if (method === 'thread/turns/list') return { data: [turn] }
    assert.equal(method, 'thread/items/list')
    const page = args.cursor ? rows.slice(2) : rows.slice(0,2)
    return { data: page.map((item) => ({ turnId: wrong ? 'other' : turn.id, item })), nextCursor: args.cursor ? null : 'next' }
  })
  const read = (p, id, archived, opts) => readCodex(p, id, archived, opts && { ...opts, last: rows.at(-1) }, run)
  const {id} = await importHistory(s, p, 'codex', thread, read)
  turn.items = [first, rows.at(-1)]
  await assert.rejects(syncHistory(s,p,id,read), /分歧/)
  assert.equal(s.read(id).length, 2)
  wrong = false
  assert.equal((await syncHistory(s,p,id,read)).added, 2)
  assert.equal((await syncHistory(s,p,id,read)).added, 0)
  assert.deepEqual(s.read(id).map((m) => m.body), ['one','first answer','two','second answer'])
})
