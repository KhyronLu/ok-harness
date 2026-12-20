import { createServer } from 'node:http'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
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
