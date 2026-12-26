import { createServer } from 'node:http'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { database, hash, uid } from '../server/store.mjs'
import { importHistory, rememberLocal } from '../server/projects.mjs'
import { web, ticket } from '../server/web.mjs'
import { cleanEnv } from '../server/runtime.mjs'
import { windowPermissions } from '../server/window-access.mjs'
if (process.platform !== 'darwin') {
  console.log('Requires macOS and WebKit')
  process.exit(0)
}
const run = promisify(execFile)
const folder = mkdtempSync(join(tmpdir(), 'okh-test-webkit-'))
const program = join(folder, 'PreviewTest')
const project = realpathSync(mkdtempSync(join(homedir(), '.okh-mac-project-')))
const s = database(folder)
const snapshots = new Map()
const attempts = []
const app = web(s, resolve('dist'), {
  scanHistory: async () => ({
    rows: [{ path: project, source: 'codex', id: 'fixture-thread' }],
    unavailable: [],
  }),
  historyList: async () => ({ items: [] }),
  load: async () => ({ projects: [], agents: [{ id: 'codex', name: 'Codex' }, { id: 'antigravity', name: 'Antigravity' }] }),
  readSnapshot: async (_, origin) => snapshots.get(origin.source),
  continuation: {
    control: async ({ agent, command, text }) => {
      attempts.push([agent, command, text])
      if (command === 'inspectWindow') return 'ready'
      const windowCode = agent === 'codex' ? 'wrong' : 'draft'
      throw Object.assign(Error('blocked-' + windowCode), { status: 409, windowCode })
    },
    resume: async () => assert.fail('Unexpected CLI call'),
  },
})
let requests = 0,
  shared = false
const fixture = createServer((req, res) => {
  requests++
  // In-site navigation can have its own referrer. The parent app's
  // origin, pairing fragment and cookie must never arrive here.
  if (
    req.headers.cookie ||
    req.headers.referer?.includes('#') ||
    req.headers.referer?.startsWith('http://127.0.0.1:' + app.server.address().port + '/')
  )
    shared = true
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end(
    req.url === '/second' ? '<title>Second</title>' : '<title>Isolated</title><a href="/second">Next</a>',
  )
})
const listen = (server) => new Promise((ok) => server.listen(0, '127.0.0.1', ok))
try {
  // Test the installed SDK and the actual helper request formats without
  // opening the clients or depending on the developer's grants.
  const access = await windowPermissions()
  for (const name of ['antigravity', 'gemini', 'grok']) assert.equal(typeof access[name], 'boolean', name)
  const matcher = join(folder, 'ModelLabelTest')
  await run('swiftc', ['-D', 'OKH_MODEL_LABEL_TEST', 'mac/PhoneBridge.swift', '-o', matcher])
  const inspect = (params) => execFileSync(matcher, { input: JSON.stringify(params), encoding: 'utf8' })
  for (const [text, props, expected] of [
    ['\n', { count: 0 }, ''],
    ['\r\n', { count: 0 }, ''],
    ['\u200b', { disabledSend: true }, ''],
    ['请输入', { count: 0, placeholder: '请输入' }, ''],
    ['请输入', { count: 3, placeholder: '请输入' }, '请输入'],
    ['\n', { count: 1, disabledSend: true }, '\n'],
    ['\n', { count: 1, idlePrompt: true }, ''],
    ['\n', { count: 2, idlePrompt: true }, '\n'],
    ['\n\n', { count: 2, idlePrompt: true }, '\n\n'],
    [' ', { count: 1, idlePrompt: true }, ' '],
    ['a\n', { count: 2, idlePrompt: true }, 'a\n'],
    ['\n', {}, '\n'],
    [' ', { disabledSend: true }, ' '],
    ['保留我\n', { count: 0, disabledSend: true }, '保留我\n'],
  ]) {
    assert.equal(inspect({ command: 'editorText', agent: 'antigravity', text, ...props }), expected)
  }
  const noProject = 'Select project, current: No Project'
  for (const [query, text, expected] of [
    ['?project=outside-of-project', noProject, true],
    ['?project=outside-of-project', noProject + ' copy', false],
    ['?project=outside-of-project&project=work', noProject, false],
    ['?project=work', 'No Project', false],
    ['', noProject, false],
    ['', 'No Project', true],
  ]) {
    const url = 'http://127.0.0.1:51803/' + query
    assert.equal(inspect({ command: 'outsideProject', url, text }).trim(), expected ? 'matches' : 'different')
  }
  const threadId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  for (const [url, text, expected] of [
    ['app://-/index.html', '测试窗口', true],
    ['app://-/index.html', '测试窗口 — Codex', true],
    ['app://-/index.html', '测试窗口 - ChatGPT', true],
    ['app://-/index.html', '测试窗口 2', false],
    ['app://-/local/' + threadId, '已重命名', true],
    ['app://-/local/' + threadId.replace('aaaa', 'bbbb'), '测试窗口', false],
    ['https://example.org/local/' + threadId, '测试窗口', false],
  ]) {
    const input = { command: 'codexPage', agent: 'codex', url, title: '测试窗口', text, threadId }
    assert.equal(inspect(input).trim(), expected ? 'matches' : 'different')
  }
  for (const [agent, text, expected] of [
    ['codex', '\n', ''],
    ['codex', ' \n', ' '],
    ['codex', '\n\n', '\n'],
    ['codex', 'a\nb\n', 'a\nb'],
    ['codex', '你好\u00a0Codex\n', '你好 Codex'],
    ['antigravity', 'a\nb\n', 'a\nb\n'],
  ]) {
    const input = JSON.stringify({ command: 'editorText', agent, text })
    assert.equal(execFileSync(matcher, { input, encoding: 'utf8' }), expected)
  }
  for (const [model, effort, text, expected] of [
    ['gemini-helium', 'xhigh', 'Select model, current: Gemini Helium Extra High. Applies to /btw and messages sent after this turn', true],
    ['gemini-helium', 'high', 'Select model, current: Gemini Helium Extra High', false],
    ['gemini-4-neon', 'medium', 'Select model, current: Gemini Neon Medium', true],
    ['gemini-4-neon', 'medium', 'Select model, current: Gemini Carbon Medium', false],
    ['gpt-6.3-astra', 'persistent', 'GPT-6.3 Astra Persistent', true],
    ['gpt-6.3-astra', 'low', 'GPT-6.3 Astra 轻度', true],
    ['gpt-6.3-astra', 'low', '选择模型，当前：GPT-6.3 Astra 轻度', true],
    ['gpt-6.3-astra', 'low', 'GPT-6.3 Astra 低', true],
    ['gpt-6.3-astra', 'low', 'GPT-6.3 Astra Low', true],
    ['gpt-6.3-astra', 'medium', 'GPT-6.3 Astra 轻度', false],
    ['gpt-6.3-astra', 'low', 'GPT-6.3 Astra 中', false],
    ['gpt-6.3-astra', 'low', 'GPT-6.3 Astra 高', false],
    ['gpt-6.3-astra', 'medium', 'GPT-6.3 Astra 中', true],
    ['gpt-6.2-astra', 'high', 'GPT-6.2 Astra 高', true],
    ['gpt-6.2-astra', 'high', 'GPT-6.2 Astra 中', false],
    ['gpt-6.2-astra', 'high', 'GPT-6.2 Sol 高', false],
    ['gpt-6.3-astra', 'max', 'GPT-6.3 Astra Persistent', false],
    ['gpt-6', '', 'GPT-6.3 Astra Max', false],
  ]) {
    const input = JSON.stringify({ choice: { model, effort }, text })
    assert.equal(execFileSync(matcher, { input, encoding: 'utf8' }).trim(), expected ? 'matches' : 'different')
  }
  console.log('Native model and effort labels verified')
  await run('swiftc', [
    '-parse-as-library',
    'mac/PreviewTabs.swift',
    'test/native-preview.swift',
    '-o',
    program,
  ])
  await Promise.all([listen(app.server), listen(fixture), app.refresh()])
  const room = s.create({ kind: 'chat', members: ['codex'], topic: 'Fixture' })
  s.post(
    room,
    'codex',
    '[Fixture link](http://127.0.0.1:' +
      fixture.address().port +
      '/first) · [GitHub](https://github.com/KhyronLu/ok-harness)',
  )
  const { stdout } = await run(program, [], {
    timeout: 85000,
    env: {
      ...cleanEnv(),
      QA_BASE: 'http://127.0.0.1:' + app.server.address().port + '/',
      QA_PAIR: ticket(s),
    },
  })
  console.log(stdout.trim())
  assert(requests >= 2)
  assert.equal(shared, false)
  const p = await rememberLocal(s, project)
  for (const agent of ['codex', 'antigravity']) {
    const uuid = uid()
    const title = 'QA-' + agent
    const key = agent === 'codex' ? uuid : hash('agy:antigravity:' + uuid)
    const snapshot = {
      agent, title, native: { app: agent, uuid, title },
      messages: [{ author: 'me', body: 'Native test for ' + agent }, { author: agent, body: 'ok' }],
    }
    snapshots.set(agent, snapshot)
    await importHistory(s, p, agent, key, async () => snapshot)
  }
  await run(program, [], {
    timeout: 60000,
    env: {
      ...cleanEnv(),
      QA_BASE: 'http://127.0.0.1:' + app.server.address().port + '/',
      QA_PAIR: ticket(s),
      QA_BLOCK_SEND: '1',
    },
  })
  assert.deepEqual(attempts, ['codex', 'antigravity'].flatMap((agent) => [
    [agent, 'send', 'draft-' + agent], [agent, 'inspectWindow', undefined],
  ]))
  console.log('WebKit kept drafts and the same page across simulated Codex and Antigravity rejections')
} catch (e) {
  console.error(e.stdout || e.stderr?.slice(0, 1500) || e.message)
  process.exitCode = 1
} finally {
  app.server.close()
  fixture.close()
  s.db.close()
  rmSync(project, { recursive: true, force: true })
  rmSync(folder, { recursive: true, force: true })
}
