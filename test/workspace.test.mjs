import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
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
import { listDesktop, readDesktop, desktopActivity } from '../server/desktop-history.mjs'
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
    db.exec('CREATE TABLE trajectory_metadata_blob(data blob)')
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
  assert.equal(records.length, 2)
  assert.equal((await listDesktop('antigravity', p, true, home)).length, 0)
  assert.equal(records[0].title, 'First question')
  assert(!JSON.stringify(records).includes(home))
  const read = (p, id, archived) => readDesktop('antigravity', p, id, archived, home)
  await assert.rejects(read({ ...p, path: root + '-no' }, records[0].id, false))
  const { id } = await importHistory(s, p, 'antigravity', records[0].id, read)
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
