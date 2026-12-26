import { chromium, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'
import { inventory } from '../server/inventory.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-first-run-')))
const folder = join(root, 'Notes')
mkdirSync(folder)
const store = database(root)
let desktop = null
let authenticated = false
let authRequests = 0
let loginChecks = 0
let accessChecks = 0
let grants = { antigravity: false, gemini: false, grok: false }
const grokActions = []
const tools = new Set(),
  sent = []
const prepared = []
const app = web(store, resolve('dist'), {
  manageSidecar: async (action) => {
    prepared.push(action)
    return { installed: prepared.includes('prepare') && !prepared.includes('remove'), ready: false }
  },
  permissions: async () => {
    accessChecks++
    return grants
  },
  gemini: { availability: async () => 'missing' },
  accounts: {
    list: async () => {
      loginChecks++
      return { codex: 'missing', antigravity: authenticated ? 'connected' : 'unconfirmed' }
    },
    login: async (id, reauthorize) => {
      assert.equal(id, 'antigravity')
      assert.equal(reauthorize, authenticated)
      authRequests++
      authenticated = true
    },
  },
  probe: async (action = 'probe') => {
    grokActions.push(action)
    if (action === 'returnToChat') desktop = { code: 'ready', bot: 'Example' }
    return desktop
  },
  load: () =>
    inventory({
      has: (id) => tools.has(id),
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
  assert.deepEqual(store.rooms(), [])
  if (process.env.OKH_SHOTS) {
    mkdirSync(process.env.OKH_SHOTS, { recursive: true })
    await p.screenshot({ path: join(process.env.OKH_SHOTS, 'first-run.png') })
  }
  await click('连接 Gemini')
  await p.getByText(/未找到 Gemini Mac 客户端/).waitFor()
  assert.equal(await p.getByText('前往 Google 下载').getAttribute('href'), 'https://gemini.google/mac')
  await p.keyboard.press('Escape')
  if (process.platform !== 'win32') assert.equal(loginChecks, 0)
  assert.equal(accessChecks, 0)
  await click('管理连接')
  await p.getByText('OAuth 登录', { exact: true }).waitFor()
  assert(!authenticated)
  await p.getByRole('button', { name: '使用 Google 登录' }).waitFor()
  assert.equal(loginChecks, 1)
  const panel = p.getByRole('region', { name: '辅助功能权限' })
  if (process.platform === 'darwin') {
    const status = panel.getByRole('status')
    await panel.getByText('未允许', { exact: true }).waitFor()
    assert.match(await panel.innerText(), /独立续写/)
    assert.match(await panel.innerText(), /本地 App Server/)
    assert.equal(await panel.getByText('打开辅助功能设置').count(), 1)
    if (process.env.OKH_SHOTS)
      await panel.screenshot({ path: join(process.env.OKH_SHOTS, 'window-grants.png') })
    grants = { antigravity: true, gemini: false, grok: null }
    await click('重新检查')
    await panel.getByText('未能确认', { exact: true }).waitFor()
    assert.equal(await status.innerText(), '权限不一致')
    assert.match(await panel.locator('.row').filter({ hasText: 'Antigravity' }).innerText(), /已允许/)
    assert.match(await panel.locator('.row').filter({ hasText: 'Gemini' }).innerText(), /未允许/)
    grants = { antigravity: true, gemini: true, grok: true }
    await click('重新检查')
    await panel.getByText('已允许', { exact: true }).waitFor()
    assert.equal(await panel.getByText('打开辅助功能设置').count(), 0)
    assert.equal(accessChecks, 3)
    const sidecar = p.getByRole('region', { name: 'Antigravity Sidecar' })
    const option = (name) => sidecar.getByRole('button', { name, exact: true })
    await option('准备配置').waitFor()
    assert.deepEqual(prepared, ['status'])
    await option('准备配置').click()
    await option('移除配置').click()
    await option('保留配置').click()
    assert.deepEqual(prepared, ['status', 'prepare'])
    await option('移除配置').click()
    await option('确认移除配置').click()
    await option('准备配置').waitFor()
    assert.deepEqual(prepared, ['status', 'prepare', 'remove'])
    assert(!grokActions.includes('access'))
    assert.deepEqual(sent, [])
  } else assert.equal(await panel.count(), 0)
  await click('使用 Google 登录')
  await p.locator('.desktop-connection .row').filter({ hasText: 'Antigravity CLI' }).getByText('已登录').waitFor()
  assert(authenticated)
  await click('重新授权')
  await p.getByText(/将启动 Antigravity CLI 官方登录/).waitFor()
  await click('取消授权操作')
  assert.equal(authRequests, 1)
  await click('重新授权')
  await click('继续官方登录')
  await p.getByRole('button', { name: '继续官方登录' }).waitFor({ state: 'hidden' })
  await p.locator('.oauth-settings button:enabled', { hasText: '重新授权' }).waitFor()
  assert.equal(authRequests, 2)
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
  await p.getByText(/本机管理/).waitFor()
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
  assert.deepEqual(errors, [])
  console.log('Fresh profile: onboarding, detection, local project and direct chat passed')
} finally {
  await browser.close()
  await new Promise((done) => app.server.close(done))
  store.db.close()
  rmSync(root, { recursive: true, force: true })
}
