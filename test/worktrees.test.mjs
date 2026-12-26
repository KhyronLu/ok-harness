import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  renameSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'
import { rememberLocal } from '../server/projects.mjs'
import { pendingTree } from '../server/worktrees.mjs'

async function fixture(t, ask) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team git-')))
  const repo = join(root, '项目')
  mkdirSync(repo)
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'core.hooksPath=/dev/null', ...args],
      { cwd: repo, encoding: 'utf8' },
    ).trim()
  git('init', '-q', '-b', 'main', '--template=')
  writeFileSync(join(repo, 'a.txt'), 'base\n')
  writeFileSync(join(repo, 'remove.txt'), 'delete this')
  git('add', '.')
  git('commit', '-qm', 'base', '--no-gpg-sign')
  const s = database(join(root, 'state'))
  const p = await rememberLocal(s, repo)
  const agents = ['codex', 'antigravity'].map((id) => ({
    id,
    name: id,
    installed: true,
    model: 'm',
    models: [{ id: 'm' }],
  }))
  const app = web(s, '.', {
    load: async () => ({ agents }),
    ask: async (id, _prompt, _m, signal, _delta, _l, _e, { cwd, sandbox }) => ask(id, cwd, sandbox, signal),
  })
  const wait = async () => {
    for (let i = 0; i < 500 && app.engine.running.size; i++) await delay(10)
    assert.equal(app.engine.running.size, 0)
  }
  t.after(async () => {
    for (const ctrl of app.engine.running.values()) ctrl.abort()
    await wait()
    app.server.close()
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  await app.refresh()
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  let cookie = ''
  const call = async (op, body = {}, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/' + op, {
      method: 'POST',
      headers: { cookie, 'X-OKH': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (op === 'pair') cookie = response.headers.get('set-cookie').split(';')[0]
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  await call('pair', { token: ticket(s) })
  const { id } = await call('create', {
    kind: 'meeting',
    group: true,
    project: p.id,
    members: agents.map((a) => a.id),
  })
  const scope = { id, project: p.id, isolated: true }
  const plan = async () => ({
    ...scope,
    ...(await call('teamCheck', scope)),
    access: 'workspace-write',
    confirmWrite: true,
    lead: 'antigravity',
    tasks: [{ title: 'edit', target: 'codex', spec: 'edit' }],
  })
  const resolve = (action, status) =>
    call('teamTree', { id, treeId: pendingTree(s, id)?.id, action, confirm: true }, status)
  return { s, id, call, git, repo, resolve, plan, wait, work: () => s.room(id).work }
}

test('isolated work includes additions, binary and deletions, gives the verifier read-only access and applies only to a clean unchanged checkout', async (t) => {
  const calls = []
  const { s, id, repo, call, git, plan, wait, work, resolve } = await fixture(t, (agent, cwd, sandbox) => {
    calls.push([agent, cwd, sandbox, readFileSync(join(cwd, 'a.txt'), 'utf8')])
    if (sandbox === 'workspace-write') {
      writeFileSync(join(cwd, 'a.txt'), 'edited\n')
      writeFileSync(join(cwd, 'b file.bin'), Buffer.from([0, 1, 2, 255]))
      rmSync(join(cwd, 'remove.txt'))
    }
    return 'done'
  })
  writeFileSync(join(repo, 'a.txt'), 'user edit\n')
  const request = await plan()
  await call('teamRun', { ...request, confirmWrite: false }, 403)
  assert(!pendingTree(s, id))
  await call('teamRun', { ...request, key: 'work' })
  await wait()
  assert.equal(work().state, 'done', JSON.stringify(work()))
  const tree = pendingTree(s, id)
  const dir = join(s.folder, 'worktrees', tree.id)
  assert.deepEqual(calls, [
    ['codex', dir, 'workspace-write', 'base\n'],
    ['antigravity', dir, 'read-only', 'edited\n'],
  ])
  assert.equal(tree.branch, 'okh/' + id.slice(0, 8) + '-1')
  assert.equal(work().changes.count, 3)
  assert.match(work().changes.stat, /b file.bin/)
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'user edit\n')
  assert(!existsSync(join(repo, 'b file.bin')))
  await call('close', { id }, 409)
  await call('linkProject', { id, project: '' }, 409)
  await call('teamTree', { id, treeId: 'wrong', confirm: true, action: 'discard' }, 409)
  assert.match((await resolve('apply', 409)).error, /未提交/)
  assert(existsSync(dir))
  writeFileSync(join(repo, 'a.txt'), 'base\n')
  git('switch', '-q', '-c', 'other')
  assert.match((await resolve('apply', 409)).error, /分支/)
  git('switch', '-q', 'main')
  writeFileSync(join(repo, '.git', 'MERGE_HEAD'), request.base + '\n')
  assert.match((await resolve('apply', 409)).error, /其他 Git 操作/)
  rmSync(join(repo, '.git', 'MERGE_HEAD'))
  // A shared exclusion can hide a previously visible addition in both worktrees.
  mkdirSync(join(repo, '.git', 'info'), { recursive: true })
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'b file.bin\n')
  assert.match((await resolve('apply', 409)).error, /刷新摘要/)
  assert.equal(work().changes.count, 2)
  rmSync(join(repo, '.git', 'info', 'exclude'))
  assert.match((await resolve('apply', 409)).error, /刷新摘要/)
  // A clean status alone cannot rule out a real patch conflict.
  git('update-index', '--assume-unchanged', 'a.txt')
  writeFileSync(join(repo, 'a.txt'), 'unrelated\n')
  assert.equal(git('status', '--porcelain'), '')
  assert.match((await resolve('apply', 409)).error, /冲突/)
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'unrelated\n')
  assert(!existsSync(join(repo, 'b file.bin')))
  git('update-index', '--no-assume-unchanged', 'a.txt')
  writeFileSync(join(repo, 'a.txt'), 'base\n')
  git('worktree', 'lock', dir)
  assert.match((await resolve('apply', 409)).error, /改动已应用/)
  assert.equal(work().tree.applied, true)
  git('worktree', 'unlock', dir)
  await resolve('apply')
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(git('rev-parse', 'HEAD'), request.base)
  assert.equal(git('diff', '--cached', '--stat'), '')
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8'), 'edited\n')
  assert.deepEqual(readFileSync(join(repo, 'b file.bin')), Buffer.from([0, 1, 2, 255]))
  assert(!existsSync(join(repo, 'remove.txt')))
  assert(!existsSync(dir))
  assert(!pendingTree(s, id))
  assert.equal(git('branch', '--list', tree.branch), '')
})

test('redo, stop, failed resume and directory substitution retain the isolated work until explicit discard', async (t) => {
  const calls = []
  const { s, id, call, git, plan, wait, work, resolve } = await fixture(
    t,
    async (_agent, cwd, _sandbox, signal) => {
      calls.push(cwd)
      writeFileSync(join(cwd, 'partial.txt'), String(calls.length))
      if (calls.length === 3) throw Error('failed')
      await new Promise((ok) => signal.addEventListener('abort', ok, { once: true }))
      return 'stopped'
    },
  )
  const started = async (count) => {
    for (let i = 0; i < 500 && calls.length < count; i++) await delay(10)
    assert.equal(calls.length, count, JSON.stringify(work()))
  }
  // The project was added before the Mac was restarted: its disk has another number now.
  const [row] = s.list('registered:')
  s.set('registered:' + row.linked.id, { ...row, identity: row.identity.with(1, '1') })
  await call('teamRun', await plan())
  await started(1)
  const tree = pendingTree(s, id)
  await resolve('discard', 409)
  // Another restart while the work is still waiting to be handled.
  s.set('team-tree:' + id, { ...tree, identity: tree.identity.with(1, '1') })
  await call('teamTask', { id, task: work().tasks[0].id, op: 'redo' })
  await started(2)
  await call('stop', { id })
  await wait()
  assert.equal(work().state, 'stopped')
  assert.equal(work().changes.count, 1)
  const resumed = { ...(await plan()), resume: work().id }
  await call('teamRun', { ...resumed, confirmWrite: false }, 403)
  await call('teamRun', resumed)
  await wait()
  assert.equal(work().state, 'failed')
  assert.equal(pendingTree(s, id).id, tree.id)
  const dir = calls[0]
  assert.deepEqual(calls, [dir, dir, dir])
  renameSync(dir, dir + '-old')
  mkdirSync(dir)
  await resolve('discard', 409)
  assert(existsSync(dir))
  rmSync(dir, { recursive: true })
  renameSync(dir + '-old', dir)
  await resolve('discard')
  assert(!existsSync(dir))
  assert.equal(git('branch', '--list', tree.branch), '')
  assert.equal(git('status', '--porcelain'), '')
})
