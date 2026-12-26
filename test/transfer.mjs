import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, webkit } from 'playwright'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'

if (process.platform !== 'darwin') {
  console.log('Manual handoff requires macOS')
  process.exit(0)
}
const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-transfer-ui-')))
const s = database(root)
const opened = [],
  sent = [],
  errors = []
const app = web(s, resolve('dist'), {
  load: async () => ({ agents: [], projects: [] }),
  historyList: async () => [],
  measurements: { root },
  transfer: async (params) => {
    opened.push(params)
    return { opened: true, draft: !!params.body }
  },
  ask: async (id) => {
    sent.push(id)
    return 'Unexpected agent call'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } })
  page.setDefaultTimeout(7000)
  page.on('pageerror', (err) => errors.push(err.message))
  // Exercise the copy button without reading or changing the user's clipboard.
  await page.addInitScript(() => {
    window.copies = []
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => window.copies.push(text) },
    })
  })
  const base = 'http://127.0.0.1:' + app.server.address().port
  const button = (scope, name) => scope.getByRole('button', { name, exact: true })
  const entry = button(page.locator('.navbody'), '手动接续')
  const sheet = page.locator('dialog[open]')
  const client = sheet.getByLabel('接续客户端', { exact: true })
  const question = sheet.getByLabel('问题', { exact: true })
  const answer = sheet.getByLabel('回复', { exact: true })
  const bot = sheet.getByLabel('Grok Bot ID 或分享链接', { exact: true })
  const prefill = button(sheet, '预填 Grok Bot 草稿')
  const save = button(sheet, '保存问答')
  const feed = page.locator('.timeline')
  const more = button(page, '继续手动接续')
  async function open(control) {
    const [reply] = await Promise.all([page.waitForResponse(base + '/api/openTransfer'), control.click()])
    assert(reply.ok())
    await sheet.getByRole('status').filter({ hasText: '尚未发送' }).waitFor()
  }
  async function fields(q = '', a = '') {
    assert.equal(await question.inputValue(), q)
    assert.equal(await answer.inputValue(), a)
  }
  async function saveTurn(expected) {
    await save.click()
    await sheet.waitFor({ state: 'hidden' })
    await feed.getByText(expected.at(-1), { exact: true }).waitFor()
    await more.waitFor()
    assert.deepEqual(await feed.locator('.message-body').allInnerTexts(), expected)
    assert.equal(s.rooms().length, 1)
    const [room] = s.rooms()
    assert.equal(room.state, 'closed')
    assert.equal(room.transfer, 'grok')
    assert.deepEqual(
      s.recent(room.id).map(({ author, body }) => [author, body]),
      expected.map((body, index) => [index % 2 ? 'manual-grok' : 'me', body]),
    )
    return room.id
  }

  await page.goto(base + '/#' + ticket(s))
  await entry.click()
  await sheet.getByRole('heading', { name: '手动接续', exact: true }).waitFor()
  await client.selectOption('gemini')
  await fields()
  assert(await save.isDisabled())
  assert.deepEqual(opened, [])
  const first = '第一行问题\n第二行问题'
  const note = '仅供 Gemini 的手动回复'
  await question.fill(first)
  await button(sheet, '复制问题').click()
  assert.deepEqual(await page.evaluate(() => window.copies), [first])
  assert.deepEqual(opened, [])
  await answer.fill(note)
  await open(button(sheet, '打开客户端'))
  assert.equal(opened[0].client, 'gemini')
  assert(!opened[0].body && !opened[0].question && !opened[0].answer && !opened[0].bot)
  await fields(first, note)
  await client.selectOption('antigravity')
  await fields()
  await open(button(sheet, '打开客户端'))
  assert.equal(opened[1].client, 'antigravity')
  assert(!opened[1].body)
  await question.fill('Antigravity 独立草稿')
  await client.selectOption('grok')
  await fields()
  const link = 'https://x.ai/bot/agent/Example-42'
  const q1 = '请总结这段示例文字'
  const a1 = '首轮手动粘贴的回复'
  await bot.fill(link)
  for (const invalid of [first, 'x'.repeat(1001)]) {
    await question.fill(invalid)
    assert(await prefill.isDisabled())
    assert.equal(await question.inputValue(), invalid)
  }
  await question.fill(q1)
  await client.selectOption('gemini')
  await fields(first, note)
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'hidden' })
  await entry.click()
  await client.selectOption('grok')
  await fields(q1)
  assert.equal(await bot.inputValue(), link)
  await open(prefill)
  assert.equal(opened.length, 3)
  assert.equal(opened[2].client, 'grok')
  assert.equal(opened[2].bot, link)
  assert.equal(opened[2].body, q1)
  await fields(q1)
  assert(await save.isDisabled())
  assert.deepEqual(s.rooms(), [])
  assert.deepEqual(sent, [])
  await answer.fill(a1)
  const id = await saveTurn([q1, a1])

  await page.setViewportSize({ width: 390, height: 760 })
  await more.click()
  await fields()
  assert.equal(await client.inputValue(), 'grok')
  assert(await client.isDisabled())
  const rect = await sheet.boundingBox()
  assert(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 390 && rect.y + rect.height <= 760)
  assert(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const q2 = '请补充第二轮例子'
  const a2 = '第二轮手动回复'
  await question.fill(q2)
  await answer.fill(a2)
  assert.equal(await saveTurn([q1, a1, q2, a2]), id)
  await page.setViewportSize({ width: 1280, height: 840 })
  await entry.click()
  await client.selectOption('grok')
  await fields()
  await client.selectOption('gemini')
  await fields(first, note)
  await client.selectOption('antigravity')
  await fields('Antigravity 独立草稿')
  assert.equal(opened.length, 3)
  assert.deepEqual(sent, [])
  assert.deepEqual(errors, [])
  console.log('Manual handoff passed for isolated drafts, copy, open, Grok prefill and two saved turns')
} finally {
  await browser.close()
  await new Promise((done) => app.server.close(done))
  s.db.close()
  rmSync(root, { recursive: true, force: true })
}
