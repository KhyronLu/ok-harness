import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  cachedCodexModels,
  desktopReader,
  desktopCodexIndex,
  desktopThreads,
  indexedCLIThread,
  recentCodex,
  uniqueCodexFolder,
} from '../server/codex-desktop.mjs'
import { readCodex } from '../server/codex-history.mjs'
import { installed, command } from '../server/runtime.mjs'

test('desktop-only mode rejects Codex CLI launches before spawn', (t) => {
  const before = process.env.OKH_CODEX_CLI
  t.after(() => {
    if (before == null) delete process.env.OKH_CODEX_CLI
    else process.env.OKH_CODEX_CLI = before
  })
  process.env.OKH_CODEX_CLI = 'off'
  assert.equal(installed('codex'), false)
  for (const verb of ['exec', 'resume', 'app-server', 'login'])
    assert.throws(() => command('codex', [verb]), /已禁用/)
})

test('desktop receipts require matching workspace, source, parent and start time', async (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'okh-client-')))
  const state = new DatabaseSync(join(dir, 'state_5.sqlite'))
  const history = new DatabaseSync(join(dir, 'thread_history_1.sqlite'))
  t.after(() => {
    state.close()
    history.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  state.exec(
    `create table threads(id,cwd,name,title,source,model,reasoning_effort,created_at,updated_at,history_mode,attached_thread_parent_id,archived);`,
  )
  const add = state.prepare(
    "insert into threads values (?,?,null,'Hello',?,'gpt-test','medium',?,11,'paginated',?,?)",
  )
  const p = { path: join(dir, 'example') }
  add.run('thread', p.path, 'vscode', 10, null, 0)
  add.run('old', p.path, 'vscode', 9, null, 0)
  add.run('other', p.path, 'cli', 10, null, 0)
  add.run('child', p.path, 'vscode', 10, 'thread', 0)
  add.run('archived', p.path, 'vscode', 10, null, 1)
  assert.deepEqual(
    recentCodex(10999, dir).map((x) => x.id),
    ['thread'],
  )
  assert.equal(desktopThreads(p, null, dir).data.length, 2)
  assert.equal(desktopCodexIndex(false, dir).rows.length, 2)
  assert.equal(desktopCodexIndex(true, dir).rows.length, 3)
  assert.equal(desktopThreads(p, null, dir, false, true).data[0].id, 'archived')
  if (process.platform === 'win32') {
    const alias = { path: '\\\\?\\' + p.path.toUpperCase() }
    assert.equal(desktopThreads(alias, null, dir).data.length, 2)
    assert.equal(typeof desktopReader(alias, 'thread', dir), 'function')
  }
  assert.equal(desktopThreads(p, null, dir, true).data.length, 3)
  assert.equal(desktopReader(p, 'other', dir), undefined)
  assert.equal(indexedCLIThread(p, 'other', dir), true)
  for (const id of ['thread', 'child', 'archived', 'missing'])
    assert.equal(indexedCLIThread(p, id, dir), false)
  assert.equal(indexedCLIThread({ path: dir }, 'other', dir), false)
  assert.equal(indexedCLIThread(p, 'other', dir, true), false)
  assert.equal(desktopReader({ path: dir }, 'thread', dir), undefined)
  assert.equal(uniqueCodexFolder(p.path, dir), true)
  add.run('duplicate', join(dir, 'another', 'example'), 'vscode', 10, null, 0)
  assert.equal(uniqueCodexFolder(p.path, dir), false)
  history.exec(`create table thread_turns(thread_id,turn_id,status,started_at,completed_at,rollout_ordinal);
    create table thread_items(thread_id,turn_id,item_type,started_at_ms,item_json,rollout_ordinal);
    insert into thread_turns values('thread','t1','completed',10,11,1)`)
  const entries = [
    { type: 'userMessage', content: [{ type: 'text', text: 'Hello' }] },
    { type: 'reasoning', text: 'private' },
    { type: 'agentMessage', phase: 'commentary', text: 'checking' },
    { type: 'agentMessage', phase: 'final_answer', text: 'Done' },
  ]
  entries.forEach((item, i) =>
    history
      .prepare("insert into thread_items values('thread','t1',?,?,?,?)")
      .run(item.type, 10000 + i, JSON.stringify(item), i),
  )
  const read = desktopReader(p, 'thread', dir)
  const r = await readCodex(p, 'thread', false, { last: {} }, read)
  assert.equal(r.native.client, 'vscode')
  assert.equal(r.effort, 'medium')
  assert.deepEqual(
    r.messages.map((m) => m.body),
    ['Hello', 'Done'],
  )
  assert.doesNotMatch(JSON.stringify(r), /private/)
  const result = await read((call) =>
    call('thread/items/list', { threadId: 'thread', turnId: 't1', sortDirection: 'asc', limit: 10 }),
  )
  assert.deepEqual(result.data.map((row) => row.item.text).filter(Boolean), ['checking', 'Done'])
  await assert.rejects(
    read((call) =>
      call('thread/items/list', { threadId: 'other', turnId: 't1', sortDirection: 'asc', limit: 10 }),
    ),
  )
  writeFileSync(
    join(dir, 'models_cache.json'),
    JSON.stringify({
      models: [
        { slug: 'gpt-test', visibility: 'list', supported_reasoning_levels: [{ effort: 'medium' }] },
        { slug: 'gpt-hidden', visibility: 'hide' },
      ],
    }),
  )
  assert.deepEqual(
    cachedCodexModels(dir).map((m) => m.id),
    ['gpt-test'],
  )
})
