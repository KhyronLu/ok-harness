import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, mkdirSync, renameSync, symlinkSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { codexIndex } from '../server/codex-history.mjs'
import { desktopIndex, readDesktop } from '../server/desktop-history.mjs'
import { agentIndex, agentThreads, readAgent } from '../server/agent-history.mjs'
import { historyIndex, projectDiscovery } from '../server/discovery.mjs'
import { database } from '../server/store.mjs'
import { projectCatalog, rememberLocal } from '../server/projects.mjs'

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'okh-discovery-')))
  const folder = (...parts) => {
    const path = join(home, ...parts)
    mkdirSync(path, { recursive: true })
    return path
  }
  const s = database(folder('data'))
  t.after(() => {
    s.db.close()
    rmSync(home, { recursive: true, force: true })
  })
  const path = folder('Example & 设计')
  return { home, folder, path, project: { id: 'demo', path }, s }
}

test('discovery paginates read-only Codex lists, ignores child turns and tolerates a missing provider', async (t) => {
  const { path } = fixture(t)
  const empty = join(path, 'Other')
  const run = (fn) =>
    fn(async (method, params) => {
      if (method === 'project/list') return { data: [{ roots: [{ path: empty }] }] }
      assert.equal(method, 'thread/list')
      assert.equal(params.useStateDbOnly, true)
      const base = { cwd: path, source: 'cli', preview: 'private text' }
      if (params.archived) return { data: [{ ...base, id: 'archive' }] }
      if (params.cursor) return { data: [{ ...base, id: 'second' }] }
      return {
        data: [
          { ...base, id: 'first' },
          { ...base, parentThreadId: 'first' },
          { ...base, ephemeral: true },
        ],
        nextCursor: 'continue',
      }
    })
  assert.deepEqual(
    (await codexIndex(false, run)).rows.map((t) => t.id),
    [undefined, 'first', 'second'],
  )
  const result = await historyIndex(true, {
    codex: (a) => codexIndex(a, run),
    claude: () => {
      throw Error('missing')
    },
  })
  assert.deepEqual(result.unavailable, ['claude'])
  assert.deepEqual(
    result.rows.map((t) => t.id),
    [undefined, 'first', 'second', 'archive'],
  )
  assert.equal(result.rows[0].path, empty)
  assert(!JSON.stringify(result).includes('private text'))
})

test('project selection is scoped to a preview and device identity, deduplicates and persists only chosen folders', async (t) => {
  const { s, folder, path } = fixture(t)
  const other = folder('Other'),
    changed = folder('Changed'),
    ignored = folder('Ignored')
  const alias = join(other, 'link')
  symlinkSync(path, alias)
  const inv = { projects: [await rememberLocal(s, other)] }
  const rows = [
    { path, source: 'codex', id: 'one' },
    { path, source: 'codex', id: 'one' },
    { path, source: 'claude', id: 'one' },
    { path, source: 'claude', archived: true, id: 'old' },
    ...[other, changed, ignored, alias].map((path) => ({ path, source: 'codex' })),
  ]
  const sync = projectDiscovery(
    s,
    () => inv,
    async () => ({ rows, unavailable: [] }),
    () => true,
  )
  assert.equal((await sync.preview('a', false)).projects[0].count, 2)
  const { projects, skipped } = await sync.preview('a', true)
  assert.equal(projects.length, 4)
  assert.equal(skipped, 1)
  assert.equal(projects[1].existing, true)
  assert.deepEqual(projects[0].counts, { codex: 1, claude: 2 })
  assert.equal(s.list('registered:').length, 1)
  const keys = projects.slice(0, 3).map((p) => p.key)
  await assert.rejects(sync.apply('b', keys, true), /过期/)
  await assert.rejects(sync.apply('a', [path], false), /变化/)
  await assert.rejects(sync.apply('a', [keys[0], keys[0]], false), /变化/)
  renameSync(changed, changed + '-moved')
  mkdirSync(changed)
  const result = await sync.apply('a', keys, true)
  assert.equal(result.added, 1)
  assert.deepEqual(result.failed, [keys[2]])
  assert.equal(result.history.length, 3)
  assert.equal(result.history.filter((t) => t.archived).length, 1)
  assert.equal(s.rooms().length, 0)
  await assert.rejects(sync.apply('a', keys, true), /过期/)
  assert.deepEqual(
    (await projectCatalog(s, { online: false })).map((p) => p.path).sort(),
    [other, path].sort(),
  )
})

test('standalone Claude Code uses the verified working directory and never reintroduces archived Desktop sessions', async (t) => {
  const { path, folder, project, home } = fixture(t)
  const logs = folder('.claude', 'projects', path.replace(/[^a-zA-Z0-9-]/g, '-'))
  const sessionId = randomUUID()
  const user = {
    type: 'user',
    message: { role: 'user', content: 'hello' },
    cwd: path,
    uuid: randomUUID(),
    sessionId,
  }
  writeFileSync(join(logs, sessionId + '.jsonl'), JSON.stringify(user) + '\n')
  const { rows } = await desktopIndex('claude', false, home)
  assert.equal(rows.length, 1)
  const r = await readDesktop('claude', project, rows[0].id, false, home)
  const live = await readDesktop('claude', project, rows[0].id, false, home, {})
  assert.equal(live.native.session, sessionId)
  assert.equal(live.native.cwd, path)
  assert(!r.native)
  assert.equal(r.client, 'cli')
  assert.equal(r.messages[0].body, 'hello')
  const metadata = folder(
    'Library',
    'Application Support',
    'Claude',
    'claude-code-sessions',
    randomUUID(),
    randomUUID(),
  )
  const name = 'local_' + randomUUID()
  writeFileSync(
    join(metadata, name + '.json'),
    JSON.stringify({ sessionId: name, cliSessionId: sessionId, cwd: path, isArchived: true }),
  )
  assert.equal((await desktopIndex('claude', false, home)).rows.length, 0)
  const [archived] = (await desktopIndex('claude', true, home)).rows
  assert.equal(archived.archived, true)
  assert.notEqual(archived.id, r.id)
  await assert.rejects(readDesktop('claude', project, r.id, false, home))
})

test('DeepSeek reads public text from concatenated frames, excluding worker sessions and other projects', async (t) => {
  const { path, project, folder, home } = fixture(t)
  for (const delegationDepth of [0, 1]) {
    const id = 'session-' + randomUUID()
    const rows = [
      { type: 'session', version: 4, cwd: path, id, delegationDepth },
      {
        type: 'user/message',
        surfaceOp: 'append',
        data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] },
      },
      {
        type: 'assistant/message',
        surfaceOp: 'append',
        data: {
          message: {
            role: 'assistant',
            source: { kind: 'model' },
            content: [
              { type: 'thinking', text: 'skip' },
              { type: 'text', text: 'hello' },
            ],
          },
        },
      },
    ]
    const file = join(folder('.dsh', 'sessions', 'example', id), 'session.v4.jsonl.zstd')
    writeFileSync(
      file,
      Buffer.concat(rows.map((row) => zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')))),
    )
  }
  const { rows } = await agentIndex('dsh', true, home)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].path, path)
  const [chat] = await agentThreads('dsh', project, false, home)
  assert.equal(chat.id, rows[0].id)
  const live = await readAgent('dsh', project, chat.id, false, home, {})
  assert.match(live.native.session, /^session-/)
  assert(live.file.version)
  assert.deepEqual(
    (await readAgent('dsh', project, chat.id, false, home)).messages.map((m) => m.body),
    ['你好', 'hello'],
  )
  await assert.rejects(readAgent('dsh', { ...project, path: home }, chat.id, false, home))
})

test('WorkBuddy excludes hidden, deleted and automated sessions, and validates transcript identity', async (t) => {
  const { path, project, folder, home } = fixture(t)
  const db = new DatabaseSync(join(folder('.workbuddy'), 'workbuddy.db'))
  db.exec(
    'CREATE TABLE sessions(id,cwd,status,custom_title,title,last_activity_at,deleted_at,is_playground,is_background_automation,visibility)',
  )
  const dir = folder('.workbuddy', 'projects', path.slice(1).replaceAll('/', '-'))
  for (const [status, deleted, bg] of [
    ['open', null, 0],
    ['archived', null, 0],
    ['hidden', null, 0],
    ['open', 1, 0],
    ['open', null, 1],
  ]) {
    const id = randomUUID()
    db.prepare("INSERT INTO sessions VALUES(?,?,?,NULL,'Example',100,?,0,?,NULL)").run(
      id,
      path,
      status,
      deleted,
      bg,
    )
    const user = {
      type: 'message',
      role: 'user',
      cwd: path,
      sessionId: id,
      content: [{ type: 'input_text', text: 'ask' }],
    }
    writeFileSync(
      join(dir, id + '.jsonl'),
      [
        user,
        { ...user, cwd: home },
        { ...user, sessionId: randomUUID() },
        { ...user, role: 'assistant', content: [{ type: 'output_text', text: 'reply' }] },
      ]
        .map((r) => JSON.stringify(r))
        .join('\n'),
    )
  }
  db.close()
  assert.equal((await agentIndex('workbuddy', true, home)).rows.length, 2)
  const { rows } = await agentIndex('workbuddy', false, home)
  assert.equal(rows.length, 1)
  const chat = await readAgent('workbuddy', project, rows[0].id, false, home)
  assert.deepEqual(
    chat.messages.map((m) => m.body),
    ['ask', 'reply'],
  )
  await assert.rejects(readAgent('workbuddy', { ...project, path: home }, rows[0].id, false, home))
})
