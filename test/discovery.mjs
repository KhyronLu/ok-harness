import { chromium, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'

// Temporary-system roots are deliberately not eligible for discovery.
const root = realpathSync(mkdtempSync(join(homedir(), '.okh-discovery-')))
const path = join(root, 'Example Studio')
const other = join(root, 'Notes')
for (const p of [path, other]) mkdirSync(p)
const s = database(join(root, 'state'))
let scans = 0,
  reads = 0
const rows = [
  { path, source: 'codex', id: 'example-1' },
  { path, source: 'antigravity', id: 'example-2' },
  { path: other, source: 'claude', id: 'example-3', archived: true },
  { path: other, source: 'claude', id: 'example-4' },
]
const reply = [{ author: 'me', body: 'hello', at: 1234 }]
const app = web(s, resolve('dist'), {
  load: async () => ({ projects: [], agents: [{ id: 'codex', name: 'Codex' }] }),
  scanHistory: async (archives) => {
    scans++
    return { rows: rows.filter((t) => archives || !t.archived), unavailable: [] }
  },
  historyList: async (project, cursor, archived) => ({
    items: rows
      .filter((t) => t.path === project.path && !!t.archived === archived)
      .map((t) => ({ ...t, title: t.id, project: project.id, updated: 1234 })),
  }),
  readHistory: async (project, id, archived) => {
    reads++
    const row = rows.find((t) => t.id === id)
    assert.equal(row.path, project.path)
    return {
      ...row,
      agent: row.source === 'claude' ? 'claude-history' : row.source,
      project: project.id,
      title: id,
      archived,
      updated: 1234,
      messages: reply,
    }
  },
  measurements: { root },
})
await app.refresh()
await new Promise((done) => app.server.listen(0, '127.0.0.1', done))
let browser
try {
  browser = process.env.OKH_WEBKIT
    ? await webkit.launch()
    : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
  const p = await browser.newPage({ viewport: { width: 1200, height: 790 } })
  p.setDefaultTimeout(6000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
  const modal = p.locator('dialog[open]')
  const open = async () => {
    await click('同步项目和会话')
    await modal.getByText('已选 2 / 2 个项目 · 3 条会话').waitFor()
  }
  const submit = async () => {
    await click('同步所选项目')
    await modal.waitFor({ state: 'hidden' })
  }
  await p.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  await p.getByText('导入本机项目和会话？').waitFor()
  assert.equal(scans, 0)
  await click('暂时跳过')
  await p.locator('.sync-intro').waitFor({ state: 'hidden' })
  await p.reload()
  await p.locator('nav').getByRole('button', { name: '设置', exact: true }).click()
  await modal.getByText('导入项目和会话', { exact: true }).waitFor()
  assert.equal(scans, 0)
  assert.equal(await p.locator('.sync-intro').count(), 0)
  await click('导入项目和会话')
  await modal.getByText('已选 2 / 2 个项目 · 3 条会话').waitFor()
  if (process.env.OKH_SHOTS)
    await modal.screenshot({
      path: join(process.env.OKH_SHOTS, 'discovery.png'),
      mask: [p.locator('.sync-description small.cut')],
    })
  assert.equal(scans, 1)
  await click('取消')
  await modal.getByText('导入项目和会话', { exact: true }).waitFor()
  assert.equal(s.list('registered:').length, 0)
  await click('导入项目和会话')
  await modal.getByText('已选 2 / 2 个项目 · 3 条会话').waitFor()
  assert.equal(scans, 2)
  assert.equal(s.list('registered:').length, 0)
  assert.equal(await modal.evaluate((el) => el.scrollWidth > el.clientWidth), false)
  await modal.getByRole('searchbox').fill('Claude')
  await click('取消全选匹配项')
  await modal.getByRole('searchbox').fill('')
  await modal.getByLabel('含归档').check()
  await modal.getByText('Claude 2').waitFor()
  await modal.getByText('已选 1 / 2 个项目 · 2 条会话').waitFor()
  assert.equal(await modal.getByLabel(other, { exact: true }).isChecked(), false)
  assert.equal(reads, 0)
  await submit()
  assert.equal(s.list('registered:').length, 1)
  assert.equal(s.rooms().length, 0)
  assert.equal(reads, 0)
  await click('Example Studio')
  await click('example-1')
  await p.locator('.message').filter({ hasText: 'hello' }).first().waitFor()
  const original = s.rooms()[0]
  assert.equal(reads, 1)
  const draft = p.locator('.box textarea').first()
  await draft.fill('keep this draft')
  await open()
  await modal.getByText('已添加', { exact: true }).waitFor()
  await modal.getByLabel('含归档').check()
  await modal.getByText('已选 2 / 2 个项目 · 4 条会话').waitFor()
  await modal.getByLabel('同时保存会话正文到本机').check()
  reply.push({ author: 'codex', body: 'later', at: 2345 })
  await submit()
  assert.equal(s.list('registered:').length, 2)
  assert.equal(s.rooms().length, 4)
  assert.equal(s.read(original.id).length, 2)
  assert.equal(await draft.inputValue(), 'keep this draft')
  s.append(original.id, 'me', 'local reply', [])
  await open()
  await modal.getByLabel('同时保存会话正文到本机').check()
  reply.push({ author: 'codex', body: 'elsewhere', at: 3456 })
  await submit()
  assert.equal(s.rooms().length, 4)
  assert.equal(s.read(original.id).at(-1).body, 'local reply')
  const updated = s.rooms().find((r) => r.origin.id === 'example-2')
  assert.equal(s.read(updated.id).at(-1).body, 'elsewhere')
  assert.equal(await draft.inputValue(), 'keep this draft')
  // A freshly cloned folder at the same path must be confirmed in this
  // window. Checking or dismissing the prompt never changes the registration.
  const saved = () => s.get('registered:' + original.project)
  const before = saved()
  renameSync(path, path + '-old')
  mkdirSync(path)
  const checkDirectory = async () => {
    await click('Example Studio 的项目选项')
    await click('检查目录')
    await modal.getByText('重新关联项目？').waitFor()
    assert(await modal.getByRole('button', { name: '重新关联', exact: true }).isDisabled())
    assert.equal(await modal.evaluate((el) => el.scrollWidth > el.clientWidth), false)
  }
  await checkDirectory()
  if (process.env.OKH_SHOTS)
    await modal.screenshot({ path: join(process.env.OKH_SHOTS, 'reconnect.png'), mask: [modal.locator('.path')] })
  await click('取消')
  assert.deepEqual(saved(), before)
  await checkDirectory()
  await modal.getByRole('checkbox').check()
  await click('重新关联')
  await modal.waitFor({ state: 'hidden' })
  assert(saved().linked.generation)
  assert.notDeepEqual(saved().identity, before.identity)
  assert.equal(s.read(original.id).at(-1).body, 'local reply')
  assert.equal(await draft.inputValue(), 'keep this draft')
  assert.deepEqual(errors, [])
  console.log(
    'Local discovery: skip, preview, selection, archives, lazy and bulk sync, reconnection and draft preservation passed',
  )
} finally {
  await browser?.close()
  await new Promise((done) => app.server.close(done))
  s.db.close()
  rmSync(root, { recursive: true, force: true })
}
