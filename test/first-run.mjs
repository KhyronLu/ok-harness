import { chromium, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'
import { inventory } from '../server/orca.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-first-run-')))
const folder = join(root, 'Notes')
mkdirSync(folder)
const store = database(root)
let native = 0
let desktop = null
const grokActions = []
const tools = new Set(),
  sent = []
const app = web(store, resolve('dist'), {
  probe: async (action = 'probe') => {
    grokActions.push(action)
    if (action === 'returnToChat') desktop = { code: 'ready', bot: 'Example' }
    return desktop
  },
  load: () =>
    inventory({
      has: (id) => tools.has(id),
      callNative: async () => {
        native++
        throw new Error('Orca not available')
      },
      discover: async (id) => [{ id: 'demo', label: id + ' demo' }],
      listCodex: async () => [{ id: 'sample', label: 'Sample' }],
    }),
  ask: async (id) => {
    sent.push(id)
    return 'Ready'
  },
  historyList: async () => [],
  measurements: { root },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const p = await browser.newPage({ viewport: { width: 1380, height: 880 } })
p.setDefaultTimeout(6000)
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
try {
  await p.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(store))
  await p.getByText('连接第一个 Agent').waitFor()
  assert(!/Orca/.test(await p.locator('body').innerText()))
  assert.deepEqual(store.rooms(), [])
  if (process.env.OKH_SHOTS) {
    mkdirSync(process.env.OKH_SHOTS, { recursive: true })
    await p.screenshot({ path: join(process.env.OKH_SHOTS, 'first-run.png') })
  }
  await click('管理连接')
  await p.getByText('本机直连', { exact: true }).waitFor()
  assert.equal(await p.getByText('启动 Orca').count(), 0)
  await p.keyboard.press('Escape')
  tools.add('antigravity')
  await click('重新检测')
  await p.getByText('和 Antigravity 聊聊').waitFor()
  const member = {
    inputValue: () =>
      p.locator('.member-chip[aria-pressed=true]').evaluate((el) => el.textContent.trim().toLowerCase()),
  }
  assert.equal(await member.inputValue(), 'antigravity')
  const draft = p.locator('.box textarea').first()
  await draft.fill('检查笔记')
  tools.add('codex')
  await app.refresh()
  await p.locator('.member-chip', { hasText: 'Codex' }).waitFor()
  assert.equal(await member.inputValue(), 'antigravity')
  assert.equal(await draft.inputValue(), '检查笔记')
  await click('新建项目')
  await click('添加已有项目')
  await p.getByText(/本机管理 · 无需 Orca/).waitFor()
  await p.locator('#folder').fill(folder)
  await click('添加项目')
  await p.locator('.welcome').getByText('Notes', { exact: true }).first().waitFor({ state: 'attached' })
  assert.equal(await member.inputValue(), 'antigravity')
  await draft.fill('测试本地项目')
  await draft.press('Enter')
  await p.getByText('Ready', { exact: true }).first().waitFor()
  assert.deepEqual(sent, ['antigravity'])
  assert.equal(store.rooms().length, 1)
  desktop = { code: 'ready', bot: 'Example' }
  await app.refresh()
  await p.locator('.navbody button').filter({ hasText: 'Grok Bot · Example' }).waitFor()
  desktop = { code: 'preview', message: '正在预览' }
  await app.refresh()
  const reconnect = p
    .locator('.navbody button')
    .filter({ hasText: 'Grok Bot · Example' })
    .filter({ hasText: '预览中' })
  await reconnect.click()
  await p.getByText('上次连接 · Example').waitFor()
  assert(!grokActions.includes('returnToChat'))
  await click('返回聊天并重连')
  await p.getByText('当前 Bot · Example').waitFor()
  assert.equal(grokActions.at(-1), 'returnToChat')
  assert.equal(await reconnect.count(), 0)
  assert.deepEqual(sent, ['antigravity'])
  assert.equal(native, 0)
  assert.deepEqual(errors, [])
  console.log('Fresh profile, no Orca: onboarding, detection, local project and direct chat passed')
} finally {
  await browser.close()
  await new Promise((done) => app.server.close(done))
  store.db.close()
  rmSync(root, { recursive: true, force: true })
}
