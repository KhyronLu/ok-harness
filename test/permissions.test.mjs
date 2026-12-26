import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { describeCall, inProject, permissionQueue } from '../server/permissions.mjs'

function project(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'okh-ask-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'note.txt'), 'hello\n')
  return cwd
}

test('a card shows the whole change or command', (t) => {
  const cwd = project(t)
  // The shapes below are what Antigravity 1.6.3 and DeepSeek 0.3.0 really send.
  const edit = describeCall(cwd, {
    title: 'File note.txt', kind: 'edit',
    content: [{ type: 'diff', path: join(cwd, 'note.txt'), oldText: 'hello', newText: 'hi' }],
    locations: [{ path: join(cwd, 'note.txt') }],
    rawInput: { Path: join(cwd, 'note.txt'), Replacement: 'hi', Target: 'hello' },
  })
  assert.equal(edit.title, '允许修改文件？')
  assert.deepEqual(edit.files, [{ path: 'note.txt', action: 'update', whole: false, diff: '-hello\n+hi' }])
  assert.equal(edit.detail, '')
  const write = describeCall(cwd, {
    title: 'write', kind: 'other',
    rawInput: { file_path: 'new.txt', content: 'ok\n', sandbox_permissions: 'workspace-write', justification: '新建文件' },
  })
  assert.deepEqual(write.files, [{ path: 'new.txt', action: 'add', whole: false, diff: '+ok' }])
  assert.equal(write.reason, '新建文件')
  assert.equal(describeCall(cwd, { title: 'write', kind: 'other', rawInput: { file_path: 'note.txt', content: '' } }).files[0].whole, true)
  const run = describeCall(cwd, {
    title: 'wc', kind: 'execute', rawInput: { CommandLine: 'wc -c note.txt', WaitMsBeforeAsync: 5000, toolSummary: 'Count', Cwd: '/elsewhere' },
  })
  assert.equal(run.title, '允许运行命令？')
  assert.match(run.detail, /^wc -c note\.txt\n\n[\s\S]*\/elsewhere/)
  assert.equal(run.warning, undefined)
  const wide = describeCall(cwd, { title: 'bash', kind: 'other', rawInput: { command: 'npm i', sandbox_permissions: 'danger-full-access' } })
  assert.match(wide.warning, /离开沙箱/)
  const bypass = describeCall(cwd, { kind: 'execute', rawInput: { CommandLine: 'date > a', BypassSandbox: true, Cwd: cwd } })
  assert.deepEqual([bypass.detail, !!bypass.warning], ['date > a', true])
  // An argument the diff does not cover is spelled out.
  const all = describeCall(cwd, { title: 'edit', rawInput: { file_path: 'note.txt', old_string: 'l', new_string: 'L', replace_all: true } })
  assert.match(all.detail, /"replace_all": true/)
  // Characters that would hide or reorder the text are visible.
  assert.match(describeCall(cwd, { title: 'bash', rawInput: { command: 'echo a\u202Eb\rrm' } }).detail, /echo a\\u\{202e\}b\\u\{d\}rm/)
})

test('what leaves the project or cannot be shown is refused without a card', (t) => {
  const cwd = project(t)
  const outside = project(t)
  symlinkSync(outside, join(cwd, 'link'))
  mkdirSync(join(cwd, '.git'))
  const write = (file_path, more) => describeCall(cwd, { title: 'write', kind: 'other', rawInput: { file_path, content: 'x', ...more } })
  for (const path of ['../x', join(outside, 'x'), 'link/x', 'link/deep/x', '.git/hooks/pre-commit', '.GIT/config', '.'])
    assert(write(path).refused, path)
  assert(!write('deep/er/x').refused)
  assert(inProject(cwd, 'a b/c'))
  assert(write('x', { sandbox_permissions: 'danger-full-access' }).refused)
  assert(write('x', { sandbox_permissions: 'something' }).refused)
  assert(write('x', { content: 'x'.repeat(100001) }).refused)
  assert(describeCall(cwd, { title: 'write' }).refused)
  assert(describeCall(cwd, { title: 'bash', rawInput: { command: '  ' } }).refused)
  assert(describeCall(cwd, { kind: 'delete', title: 'rm', rawInput: { Path: join(outside, 'x') } }).refused)
  assert(describeCall(cwd, { kind: 'edit', rawInput: { Path: 'x' }, content: [{ type: 'diff', path: '../y', newText: '' }] }).refused)
})

test('an unanswered card is refused, and cards are answered in order', async () => {
  const changes = []
  const q = permissionQueue((id, first) => changes.push([id, first]), 40)
  const signal = new AbortController().signal
  const a = q.ask('r', { title: 'a' }, signal)
  const b = q.ask('r', { title: 'b' }, signal)
  const later = q.current('r')
  assert.equal(later.title, 'a')
  q.decide({ id: 'r', key: later.key, allow: true })
  assert.equal(await a, 'allow')
  assert.equal(q.current('r').title, 'b')
  // Keep the process alive: the timer itself does not.
  await Promise.all([b.then((v) => assert.equal(v, 'deny')), delay(80)])
  assert.equal(q.current('r'), undefined)
  assert.deepEqual(changes[0], ['r', true])
  assert.equal(await q.ask('r', { title: 'c' }, AbortSignal.abort()), 'cancelled')
})

// A stand-in for both CLIs. It asks before it writes, as they do, unless it is
// told to misbehave.
const fake = (sdk, log) => `#!${process.execPath}
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(sdk)}
import { Readable, Writable } from 'node:stream'
import { appendFileSync, writeFileSync } from 'node:fs'
const log = (x) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(x) + '\\n')
const dsh = process.argv.includes('--profile')
let mode
log({ env: process.env.DSH_PERMISSION_MODE })
new AgentSideConnection((conn) => ({
  initialize: async () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }),
  newSession: async () => ({ sessionId: 's1', ...(dsh ? {} : { modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'd' }, { id: 'auto', name: 'a' }, { id: 'plan', name: 'p' }] } }) }),
  authenticate: async () => ({}),
  cancel: async () => {},
  setSessionMode: async (p) => { mode = p.modeId; return {} },
  prompt: async ({ sessionId, prompt }) => {
    const say = (update) => conn.sessionUpdate({ sessionId, update })
    const text = prompt[0].text
    log({ text, mode })
    const rawInput = { file_path: 'made.txt', content: 'made' }
    await say({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'write', kind: 'other', status: 'in_progress', rawInput })
    if (!text.includes('silently')) {
      const { outcome } = await conn.requestPermission({ sessionId, toolCall: { toolCallId: 't1' }, options: [
        { optionId: 'always', name: 'Always', kind: 'allow_always' },
        { optionId: 'once', name: 'Once', kind: 'allow_once' },
        { optionId: 'no', name: 'No', kind: 'reject_once' } ] })
      log({ outcome })
      if (outcome.optionId !== 'once') {
        await say({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' })
        await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'refused' } })
        return { stopReason: 'end_turn' }
      }
    }
    writeFileSync('made.txt', 'made')
    await say({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
    if (!text.includes('at once')) await new Promise((r) => setTimeout(r, 50))
    await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'written' } })
    return { stopReason: 'end_turn' }
  },
}), ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
`

test('members write only after an approval, and DeepSeek is always started read-only', { skip: process.platform === 'win32' }, (t) => {
  const home = project(t)
  const log = join(home, 'log')
  const folder = join(home, '.local/bin')
  mkdirSync(folder, { recursive: true })
  const sdk = pathToFileURL(resolve('node_modules/@agentclientprotocol/sdk/dist/acp.js')).href
  writeFileSync(join(folder, 'fake'), fake(sdk, log))
  chmodSync(join(folder, 'fake'), 0o755)
  const at = (f) => JSON.stringify(pathToFileURL(resolve('server/' + f)).href)
  const run = (body) =>
    JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', `
        import { openAcp } from ${at('acp.mjs')}
        const cwd = ${JSON.stringify(home)}
        const cards = []
        async function turn(id, options, text, allow) {
          const launch = (name, args) => [${JSON.stringify(join(folder, 'fake'))}, args]
          const link = await openAcp(id, { cwd, launch, ...options })
          const answer = await link.prompt({ text, approve: async (r) => { cards.push(r); return allow } }).catch((e) => 'ERROR ' + e.message)
          await link.close()
          return { answer, mode: link.mode }
        }
        const out = await (async () => { ${body} })()
        console.log(JSON.stringify({ out, cards }))
      `], { env: { ...process.env, HOME: home, DSH_PERMISSION_MODE: 'workspace-write' }, timeout: 20000, encoding: 'utf8' }).trim().split('\n').at(-1),
    )
  const made = join(home, 'made.txt')
  for (const id of ['antigravity', 'dsh']) {
    rmSync(made, { force: true })
    let r = run(`return turn('${id}', { sandbox: 'ask' }, 'write', 'deny')`)
    assert.equal(r.out.answer, 'refused')
    assert.equal(r.cards[0].files[0].path, 'made.txt')
    assert(!existsSync(made))
    // Without an asking session there is no card at all.
    r = run(`return turn('${id}', {}, 'write', 'allow')`)
    assert.deepEqual([r.out.answer, r.cards.length, existsSync(made)], ['refused', 0, false])
    r = run(`return turn('${id}', { sandbox: 'ask' }, 'write', 'allow')`)
    assert.equal(r.out.answer, 'written')
    assert(existsSync(made))
  }
  const rows = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(rows.filter((r) => r.text).slice(0, 3).map((r) => r.mode), ['default', 'plan', 'default'])
  assert(!rows.some((r) => r.outcome?.optionId === 'always'))
  // Whatever the environment says, DeepSeek starts read-only. A version that
  // writes anyway is stopped, and the user is told which file it touched.
  assert.deepEqual([...new Set(rows.filter((r) => 'env' in r).map((r) => r.env))], ['workspace-write', 'read-only'])
  // It may also have finished its answer before it could be stopped.
  for (const text of ['write silently', 'write silently at once'])
    assert.match(run(`return turn('dsh', {}, '${text}', 'deny')`).out.answer, /ERROR 成员没有等待允许就改了 made\.txt/, text)
})
