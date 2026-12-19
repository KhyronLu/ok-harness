import test from 'node:test'
import assert from 'node:assert/strict'
import { codexActivity } from '../server/codex-history.mjs'
import { commandLabel, publicText, activityLog } from '../server/activity.mjs'
import { orcaProgress } from '../server/orca.mjs'
import { toolLog } from '../server/tools.mjs'

test('shell comments and quoted prose do not invent commands or filename arguments', () => {
  assert.equal(commandLabel('git status --short # report; cat imaginary.json'), 'git status --short')
  assert.equal(commandLabel("bash -lc 'pwd;# cat example.txt\nnpm test'"), 'pwd · npm test')
  assert.equal(commandLabel('echo "Test sample.txt"; printf "demo.txt"'), 'echo … · printf …')
  assert.equal(commandLabel('rg "Test sample.txt" src/main.jsx'), 'rg … src/main.jsx')
  assert.equal(commandLabel('echo "# ; cat imaginary.json"; pwd'), 'echo … · pwd')
  assert.equal(commandLabel('echo a#b; pwd'), 'echo … · pwd')
  assert.equal(commandLabel('echo \\#; pwd'), 'echo … · pwd')
  assert.equal(commandLabel('# git push; cat example.txt'), undefined)
})
test('only allowlisted command summaries and public progress cross the local display boundary', () => {
  assert.equal(commandLabel('/bin/zsh -lc "git status --short"'), 'git status --short')
  assert.equal(commandLabel('/bin/zsh -lc "D=a; npm run build"'), 'npm run build')
  // Several commands, unknown programs, concatenated quoting, redirects and loops.
  assert.equal(commandLabel("/bin/zsh -lc 'pwd; uname -sm; git status -sb; ls'"), 'pwd · uname -sm · git status -sb …')
  assert.equal(commandLabel("/bin/zsh -lc 'mktemp -d'"), 'mktemp -d')
  assert.equal(commandLabel(`/bin/zsh -lc 'cat "src/common.jsx"'`), 'cat src/common.jsx')
  assert.equal(commandLabel(`/bin/zsh -lc "sed -n '1,9p;20,30p' src/main.jsx"`), 'sed -n … src/main.jsx')
  assert.equal(commandLabel(`/bin/zsh -lc 'D="/tmp/x"; '"cat >\"$D/a.js\" <<EOF\nprivate\nEOF"`), 'cat …')
  assert.equal(commandLabel("/bin/zsh -lc 'agy --help 2>&1|head -100'"), 'agy --help · head …')
  assert.equal(commandLabel("/bin/zsh -lc 'for f in a b; do ls; done'"), 'for … · ls')
  assert.equal(commandLabel('rg -n hello src/main.jsx'), 'rg -n … src/main.jsx')
  assert.equal(commandLabel('node -e "anything"'), 'node -e …')
  const remote = new URL('https://test.invalid')
  remote.username = remote.password = 'private'
  for (const input of [
    'curl -H "Authorization: Bearer private" https://test.invalid/?token=private',
    `git push ${remote.href}`,
    'cat /demo/private/.env',
    'node -e "private()"',
    'npm test; echo private',
    'python3 - <<PY\nprint("private")\nPY',
    "/bin/zsh -lc 'echo ok > /demo/private/out.txt; cat <<EOF\nprivate\nEOF'",
    '/bin/zsh -lc "printf %s \'private\' | private-tool --token=private"',
  ])
    assert.doesNotMatch(commandLabel(input) || '', /private|https?|Authorization|\.env/)
  assert.doesNotMatch(
    publicText(
      '进度\nAuthorization: Bearer private\ncookie=private\n查看 https://test.invalid/?token=private',
    ),
    /private/,
  )
  assert.equal(publicText('<analysis>internal</analysis>'), '')
})
test('steps keep chronological positions across simultaneous calls, compaction and failures', () => {
  const log = toolLog(
    () => 11,
    () => {},
  )
  const cmd = {
    id: 'hidden-id',
    type: 'commandExecution',
    command: 'git diff --stat',
    aggregatedOutput: 'private',
  }
  log.codex(cmd, false)
  log.codex({ id: 'm', type: 'mcpToolCall', tool: 'read_note', arguments: { secret: 'private' } }, false)
  log.codex({ type: 'reasoning', content: 'private' }, true)
  log.codex({ type: 'agentMessage', phase: 'commentary', text: '开始核对' }, true)
  log.codex({ id: 'm', type: 'mcpToolCall', status: 'completed' }, true)
  log.codex({ ...cmd, status: 'failed', exitCode: 2, durationMs: 82 }, true)
  log.codex({ type: 'agentMessage', phase: 'final_answer', text: 'private' }, true)
  log.codex({ id: 'compact', type: 'contextCompaction' }, false)
  log.codex({ id: 'compact', type: 'contextCompaction' }, true)
  const a = log.timeline(true)
  assert.deepEqual(
    a.steps.map((t) => t.type),
    ['tool', 'tool', 'note', 'compact'],
  )
  assert.deepEqual(
    a.steps.map((t) => t.state),
    ['failed', 'completed', undefined, 'completed'],
  )
  assert.equal(a.steps[0].exitCode, 2)
  assert.equal(a.steps[0].durationMs, 82)
  assert.equal(a.steps[1].label, 'read_note')
  assert.doesNotMatch(JSON.stringify(a), /private|hidden-id/)
  assert.doesNotMatch(JSON.stringify(log.read(true)), /开始核对|read_note|git diff/)
  const capped = activityLog(2)
  for (let i = 0; i < 5; i++) capped.note('note' + i)
  assert.equal(capped.read().skipped, 3)
  assert.equal(capped.read().steps[0].text, 'note3')
})
const project = { path: '/demo' },
  origin = { id: 'aaa' },
  target = { body: 'answer', author: 'codex', at: 4000 }
const turn = {
  id: 'turn',
  startedAt: 4,
  items: [{ type: 'agentMessage', phase: 'final_answer', text: 'answer' }],
}
test('historical trace verifies the saved project and matching message before reading paged items', async () => {
  let reads = 0
  const run = (fn) =>
    fn(async (method, p) => {
      if (method === 'thread/list') return { data: [{ id: 'aaa', source: 'cli', cwd: '/demo' }] }
      if (method === 'thread/turns/list') return { data: [turn] }
      assert.equal(method, 'thread/items/list')
      assert.equal(p.turnId, 'turn')
      assert.equal(p.deferOutput.commandExecution, true)
      reads++
      const item = p.cursor
        ? { id: 'run', type: 'commandExecution', command: 'npm test', exitCode: 0 }
        : { type: 'agentMessage', phase: 'commentary', text: '进度' }
      return { data: [{ turnId: 'turn', item }], nextCursor: p.cursor ? null : 'next' }
    })
  const a = await codexActivity(project, origin, target, run)
  assert.equal(a.steps[0].text, '进度')
  assert.equal(a.steps[1].label, 'npm test')
  await assert.rejects(codexActivity({ path: '/other' }, origin, target, run))
  await assert.rejects(codexActivity(project, origin, { ...target, body: 'unmatched' }, run))
  assert.equal(reads, 2)
})
test('legacy store loads just one matching turn and rejects a shifted cursor', async () => {
  let mismatch = false
  const run = (fn) =>
    fn(async (method, p) => {
      if (method === 'thread/list') return { data: [{ id: 'aaa', source: 'cli', cwd: '/demo' }] }
      if (method === 'thread/items/list') throw new Error('unsupported')
      if (p.itemsView === 'summary')
        return { data: p.limit === 1 ? [] : [{ id: 'other', items: [] }, turn], nextCursor: 'position' }
      assert.equal(p.cursor, 'position')
      assert.equal(p.limit, 1)
      return {
        data: [{ id: mismatch ? 'other' : 'turn', items: [{ type: 'contextCompaction', id: 'done' }] }],
      }
    })
  assert.equal((await codexActivity(project, origin, target, run)).steps[0].type, 'compact')
  mismatch = true
  await assert.rejects(codexActivity(project, origin, target, run))
})
test('repeated Orca snapshots never double-count calls or treat approval text as public progress', () => {
  const log = toolLog(Date.now, () => {})
  const observe = orcaProgress(log)
  const rows = [
    { kind: 'approval', text: 'private' },
    { kind: 'message', role: 'assistant', text: '复核输入' },
    { kind: 'tool', name: 'Bash', state: 'running' },
    { kind: 'message', role: 'assistant', text: '已复核' },
  ]
  observe(rows, false)
  observe(rows, false)
  rows[2].state = 'completed'
  assert.equal(observe(rows, true)[0].text, '已复核')
  assert.deepEqual(
    log.timeline(true).steps.map((t) => t.type),
    ['note', 'tool'],
  )
  assert.doesNotMatch(JSON.stringify(log.timeline(true)), /private|已复核/)
  assert.equal(log.read(true).tools[0].state, 'completed')
})
