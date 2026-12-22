import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, webkit } from 'playwright'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'okh-new-chat-')))
const s = database(root)
const clients = [],
  starts = []
const app = web(s, resolve('dist'), {
  clients,
  clientOps: {
    control: async (input) => {
      starts.push(input)
      return 'review'
    },
    list: async () => (starts.length ? [{ id: 'concept-test', path: root }] : []),
    history: async () => ({
      title: '原窗口测试',
      agent: 'codex',
      messages: [{ author: 'me', body: starts[0].text }],
    }),
  },
  readSnapshot: async () => ({
    title: '原窗口测试',
    agent: 'codex',
    messages: [{ author: 'me', body: starts[0].text }],
  }),
  load: async () => ({
    agents: [{ id: 'codex', name: 'Codex', models: [{ id: 'sample', label: 'Sample' }], model: 'sample' }],
    projects: [],
  }),
  measurements: { root },
  historyList: async () => [],
  ask: async () => '离线测试完成',
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const page = await browser.newPage({ viewport: { width: 1280, height: 840 } })
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const trigger = page.getByRole('button', { name: /^选择项目，/ })
const menu = page.getByRole('dialog', { name: '选择项目' })
const search = menu.getByLabel('搜索项目')
const draft = page.locator('.box textarea').first()
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
async function open() {
  await trigger.click()
  await search.waitFor()
}
async function add(name) {
  const path = join(root, name)
  mkdirSync(path)
  await open()
  await button(menu, '新建项目').click()
  const sheet = page.locator('dialog[open]')
  await button(sheet, '添加已有项目').click()
  await sheet.locator('#folder').fill(path)
  await button(sheet, '添加项目').click()
  await trigger.getByText(name, { exact: true }).waitFor()
}
try {
  await page.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  await open()
  const alone = button(menu, '不在项目中工作')
  assert.equal(await alone.getAttribute('aria-pressed'), 'true')
  await alone.click()
  await draft.fill('直接发送')
  await draft.press('Enter')
  await page.getByText('离线测试完成').waitFor()
  assert(!s.rooms()[0].project)
  await button(page, '新对话').click()
  await draft.fill('未发送的第一条')
  await page.getByLabel('选择附件').setInputFiles({
    name: '笔记.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('仅用于隔离测试'),
  })
  const remove = button(page, '移除 笔记.txt')
  await remove.waitFor()
  await add('Project One')
  await add('第二个项目')
  assert.equal(await draft.inputValue(), '未发送的第一条')
  await open()
  await search.fill('no such directory')
  await menu.getByText('没有匹配的项目').waitFor()
  await search.fill('one')
  assert.equal(await menu.locator('.pick-list button').count(), 1)
  await search.press('Enter')
  assert.equal(await trigger.innerText(), 'Project One')
  await open()
  assert.match(await menu.locator('[aria-pressed=true]').innerText(), /Project One/)
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await remove.waitFor()
  await remove.click()
  // An explicit new draft from the sidebar must not reuse the other project's text.
  await button(page, '在 第二个项目 新建对话').click()
  assert.equal(await draft.inputValue(), '')
  await draft.fill('另一份草稿')
  await open()
  await menu.getByText('Project One', { exact: true }).click()
  assert.equal(await draft.inputValue(), '未发送的第一条')
  await button(page, '在 第二个项目 新建对话').click()
  assert.equal(await draft.inputValue(), '另一份草稿')
  await draft.fill('')
  await button(page, '在 Project One 新建对话').click()
  await page.setViewportSize({ width: 390, height: 780 })
  await open()
  const rect = await menu.boundingBox()
  assert(rect.x >= 0 && rect.x + rect.width <= 390 && rect.y >= 0 && rect.y + rect.height <= 780)
  await alone.click()
  assert.equal(await draft.inputValue(), '未发送的第一条')
  await open()
  await menu.getByText('第二个项目', { exact: true }).click()
  assert.equal(await draft.inputValue(), '未发送的第一条')
  await draft.press('Enter')
  await page.getByText('离线测试完成').waitFor()
  assert.equal(s.rooms().length, 2)
  assert(s.rooms().some((room) => room.project))
  clients.push('codex')
  await app.refresh()
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.reload()
  await button(page, '新对话').click()
  const route = page.getByLabel('新对话打开方式')
  // Without a local service, using the client means operating its window.
  assert.equal(await route.inputValue(), 'local')
  await page.getByLabel('选择附件').waitFor({ state: 'attached' })
  await route.selectOption('client')
  assert.equal(await page.getByLabel('选择附件').count(), 0)
  await draft.fill('只发送到原客户端')
  await draft.press('Enter')
  await page.getByText(/核对项目并发送/).waitFor()
  await button(page, '原会话').waitFor()
  assert.equal(starts.length, 1)
  assert.equal(starts[0].choice, undefined)
  assert.equal(starts[0].text, '只发送到原客户端')
  assert.equal(s.rooms().filter((r) => r.origin?.id === 'concept-test').length, 1)
  assert.deepEqual(errors, [])
  console.log('New chat: no project, add folder, search, keyboard, mobile and draft routing passed')
} finally {
  await browser.close()
  app.server.close()
  s.db.close()
  rmSync(root, { recursive: true, force: true })
}
