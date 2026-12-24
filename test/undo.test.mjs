import { registerFixtures } from './fixtures.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { database } from '../server/store.mjs'
import { turnUndo } from '../server/undo.mjs'
import { web, ticket } from '../server/web.mjs'

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' })
function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-undo-')))
  const cwd = join(root, 'repo')
  mkdirSync(cwd)
  git(cwd, 'init', '-q')
  const put = (name, body) => writeFileSync(join(cwd, name), body)
  put('.gitignore', 'ignored\n.env\n')
  put('a.txt', 'one\r\ntwo\n')
  put('b.js', 'b\n')
  put('逗,号 名.md', 'x\n')
  put('.env', 'KEY=1\n')
  git(cwd, 'add', '.')
  git(cwd, 'add', '-f', '.env')
  git(cwd, 'commit', '-qm', 'init')
  const s = database(join(root, 'home'))
  t.after(() => {
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const read = (name) => readFileSync(join(cwd, name), 'utf8')
  return { root, cwd, s, put, read, undo: turnUndo(s), has: (name) => !!lstatSync(join(cwd, name), { throwIfNoEntry: false }) }
}

test('one turn is taken back exactly, keeps what the user had, and can be restored', async (t) => {
  const { cwd, undo, put, read, has } = setup(t)
  put('b.js', 'my unsaved work\n')
  put('mine', 'untracked')
  git(cwd, 'add', 'mine')
  const index = readFileSync(join(cwd, '.git/index'))
  const objects = () => execFileSync('find', [join(cwd, '.git'), '-type', 'f'], { encoding: 'utf8' }).split('\n').sort().join()
  const before = objects()
  const mark = await undo.begin(cwd)
  put('a.txt', 'one\nTWO\n')
  put('b.js', 'codex\n')
  put('.env', 'KEY=2\n')
  put('ignored', 'x')
  rmSync(join(cwd, '逗,号 名.md'))
  mkdirSync(join(cwd, 'd/e'), { recursive: true })
  put('d/e/f', Buffer.from([0, 255, 13, 10]))
  if (process.platform !== 'win32') {
    symlinkSync('b.js', join(cwd, 'link'))
    chmodSync(join(cwd, 'mine'), 0o755)
  }
  const turn = await undo.finish(mark, 'room', { member: 'codex' })
  assert.equal(turn.state, 'ready')
  assert(turn.files.some((f) => f.path === '逗,号 名.md' && f.state === 'D'))
  assert(turn.files.some((f) => f.path === '.env' && f.state === 'M'))
  assert(!turn.files.some((f) => f.path === 'ignored'))

  await undo.apply('room', turn.id, cwd)
  assert.equal(read('a.txt'), 'one\r\ntwo\n')
  assert.equal(read('b.js'), 'my unsaved work\n')
  assert.equal(read('.env'), 'KEY=1\n')
  assert.equal(read('逗,号 名.md'), 'x\n')
  assert.equal(read('ignored'), 'x')
  assert(!has('d') && !has('link'))
  if (process.platform !== 'win32') assert.equal(statSync(join(cwd, 'mine')).mode & 0o111, 0)
  await assert.rejects(undo.apply('room', turn.id, cwd), /不能再撤销/)

  await undo.apply('room', turn.id, cwd, true)
  assert.equal(read('b.js'), 'codex\n')
  assert.deepEqual([...readFileSync(join(cwd, 'd/e/f'))], [0, 255, 13, 10])
  if (process.platform !== 'win32') assert.equal(readlinkSync(join(cwd, 'link')), 'b.js')
  // The project's repository itself was only read.
  assert(index.equals(readFileSync(join(cwd, '.git/index'))))
  assert.equal(objects(), before)
})

test('a file edited after the turn stops the undo before anything is written', async (t) => {
  const { cwd, undo, put, read } = setup(t)
  const mark = await undo.begin(cwd)
  put('a.txt', 'codex\n')
  put('b.js', 'codex\n')
  const { id } = await undo.finish(mark, 'room')
  put('b.js', 'edited later\n')
  await assert.rejects(undo.apply('room', id, cwd), /b\.js/)
  assert.equal(read('a.txt'), 'codex\n')
  assert.equal(read('b.js'), 'edited later\n')
  // Unrelated later work does not matter and is kept.
  put('b.js', 'codex\n')
  put('other', 'later')
  await undo.apply('room', id, cwd)
  assert.equal(read('a.txt'), 'one\r\ntwo\n')
  assert.equal(read('other'), 'later')
})

test('commits, overlapping turns and folders outside Git are never undone by guessing', async (t) => {
  const { root, cwd, undo, put } = setup(t)
  assert.equal(await undo.begin(root), null)
  let mark = await undo.begin(cwd)
  put('b.js', 'x\n')
  git(cwd, 'commit', '-qam', 'by the agent')
  assert.equal((await undo.finish(mark, 'room')).reason, 'commit')
  mark = await undo.begin(cwd)
  const other = await undo.begin(cwd)
  put('b.js', 'y\n')
  const turn = await undo.finish(mark, 'room')
  assert.equal(turn.reason, 'overlap')
  assert.equal((await undo.finish(other, 'other')).reason, 'overlap')
  await assert.rejects(undo.apply('room', turn.id, cwd), /不能再撤销/)
  mark = await undo.begin(cwd)
  assert.equal((await undo.finish(mark, 'room')).count, 0)
})

test('a project in a subfolder leaves the rest of the repository alone', async (t) => {
  const { cwd, undo, put, read, has } = setup(t)
  mkdirSync(join(cwd, 'app'))
  put('app/x', '1')
  const mark = await undo.begin(join(cwd, 'app'))
  put('app/x', '2')
  put('app/new', 'n')
  put('b.js', 'someone else\n')
  const turn = await undo.finish(mark, 'room')
  assert.deepEqual(turn.files.map((f) => f.path).sort(), ['app/new', 'app/x'])
  await undo.apply('room', turn.id, join(cwd, 'app'))
  assert.equal(read('app/x'), '1')
  assert(!has('app/new'))
  assert.equal(read('b.js'), 'someone else\n')
})

test('old snapshots and their content are removed', async (t) => {
  const { cwd, root, s, undo, put } = setup(t)
  const mark = await undo.begin(cwd)
  put('b.js', 'x\n')
  const { id } = await undo.finish(mark, 'room')
  await undo.prune()
  await undo.apply('room', id, cwd)
  await undo.prune(Date.now() + 15 * 24 * 60 * 60 * 1000)
  assert.deepEqual(undo.turns('room'), [])
  assert.deepEqual(readdirSync(join(root, 'home/undo')), [])
  assert.equal(s.get('undo:room'), null)
})

test('a chat turn offers undo with the state after the reply, and the member is told about it', async (t) => {
  const f = setup(t)
  const prompts = []
  const agents = [{ id: 'codex', name: 'Codex', model: 'm', models: [{ id: 'm' }] }]
  const projects = [{ id: 'p', name: 'P', path: f.cwd }]
  registerFixtures(f.s, projects)
  const app = web(f.s, '.', {
    load: () => ({ agents, projects }),
    ask: async (_id, prompt, _m, _sig, _d, _l, _e, { sandbox }) => {
      prompts.push(prompt)
      if (sandbox === 'workspace-write') f.put('b.js', 'codex\n')
      return 'done'
    },
  })
  await app.refresh()
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
  t.after(() => {
    app.server.close()
    app.server.closeAllConnections()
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
  cookie = (await call('pair', { token: ticket(f.s) })).headers.get('set-cookie').split(';')[0]
  const { body } = await call('create', { kind: 'chat', members: ['codex'], topic: 't', body: 'edit it', project: 'p', access: 'workspace-write', confirmAccess: true })
  assert(body.id, JSON.stringify(body))
  const idle = async () => {
    for (let i = 0; i < 400 && (app.engine.running.has(body.id) || f.s.room(body.id).active); i++) await delay(10)
  }
  await idle()
  const { selected } = (await call('state', { id: body.id })).body
  const [turn] = selected.turns
  const reply = selected.messages.at(-1)
  assert.equal(turn.seq, reply.seq)
  assert.equal(turn.count, 1)
  assert(!turn.before && !turn.root)
  // The summary shows the project after the turn, not before it.
  assert.equal(reply.changes.count, 1)
  assert.equal((await call('turnUndo', { id: body.id, turn: turn.id })).status, 403)
  assert.equal((await call('turnUndo', { id: body.id, turn: turn.id, confirm: true })).status, 200)
  assert.equal(f.read('b.js'), 'b\n')
  await call('post', { id: body.id, body: 'next', access: 'read-only' })
  await idle()
  assert.match(prompts.at(-1), /撤销了你之前一轮.*b\.js/)
  await call('post', { id: body.id, body: 'and again', access: 'read-only' })
  await idle()
  assert.doesNotMatch(prompts.at(-1).split('and again')[1] || '', /撤销了你之前一轮/)
  assert(existsSync(join(f.cwd, 'b.js')))
})
