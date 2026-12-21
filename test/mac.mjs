import { createServer } from 'node:http'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'
import { cleanEnv } from '../server/runtime.mjs'
if (process.platform !== 'darwin') {
  console.log('Requires macOS and WebKit')
  process.exit(0)
}
const run = promisify(execFile)
const folder = mkdtempSync(join(tmpdir(), 'okh-test-webkit-'))
const program = join(folder, 'PreviewTest')
const project = realpathSync(mkdtempSync(join(homedir(), '.okh-mac-project-')))
const s = database(folder)
const app = web(s, resolve('dist'), {
  scanHistory: async () => ({
    rows: [{ path: project, source: 'codex', id: 'fixture-thread' }],
    unavailable: [],
  }),
  historyList: async () => ({ items: [] }),
  load: async () => ({ online: false, projects: [], agents: [{ id: 'codex', name: 'Codex' }] }),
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
  const matcher = join(folder, 'ModelLabelTest')
  await run('swiftc', ['-D', 'OKH_MODEL_LABEL_TEST', 'mac/PhoneBridge.swift', '-o', matcher])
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
