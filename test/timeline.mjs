import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, webkit } from 'playwright'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'

const folder = mkdtempSync(join(tmpdir(), 'okh-timeline-'))
const s = database(folder)
const members = ['codex']
const room = s.create({ kind: 'chat', topic: '研发记录', members })
const other = s.create({ kind: 'chat', topic: '其他记录', members })
const rows = []
// More messages than fit in one state response. Sequence numbers also include
// other conversations, so a position in the array is not a message number.
s.tx(() => {
  for (let i = 0; i < 2140; i++) {
    if (i % 9 === 0) s.append(other.id, 'me', '其它问题', [])
    const body = i === 85 ? '定位起点' : i === 2070 ? '定位终点' : '记录 ' + i + '\n\n内容'.repeat(i % 3)
    rows.push(s.append(room.id, i % 2 ? 'codex' : 'me', body, []))
  }
  s.set('detail:' + rows.at(-2).seq, { quotes: [{ seq: rows[85].seq, text: '定位起点' }] })
})
const agents = [{ id: 'codex', name: 'Codex', models: [{ id: 'm', label: 'Model' }], model: 'm' }]
const app = web(s, resolve('dist'), { load: async () => ({ projects: [], agents }), ask: async () => '完成' })
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  const errors = []
  p.setDefaultTimeout(9000)
  p.on('pageerror', (err) => errors.push(err.message))
  await p.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  await p.getByText('本机在线').waitFor()
  const feed = p.locator('.timeline')
  const messages = feed.locator('.message-body')
  const search = p.getByPlaceholder('搜索标题和聊天内容')
  const open = async (r) => {
    await p.evaluate((id) => window.dispatchEvent(new CustomEvent('okh-open', { detail: id })), r.id)
    await p.locator('.center').getByRole('heading', { name: r.topic, exact: true }).waitFor()
  }
  const at = async (index) => {
    await p.waitForFunction((seq) => {
      const el = document.querySelector('[data-quote-source="' + seq + '"]')
      if (!el) return false
      const box = el.getBoundingClientRect()
      const view = el.closest('.timeline').getBoundingClientRect()
      return box.top >= view.top && box.bottom <= view.bottom
    }, rows.at(index).seq)
  }
  const find = async (text, index) => {
    await search.fill(text)
    await p.locator('.message-result').filter({ hasText: text }).click()
    await at(index)
    const count = await messages.count()
    assert(count <= 60, 'Rendered ' + count + ' messages for ' + text)
  }

  // Search from a different room, revisit the same position and jump forward.
  await open(other)
  await find('定位起点', 85)
  await open(other)
  await open(room)
  await at(85)
  await find('定位终点', 2070)
  await open(other)
  await open(room)
  await at(2070)
  await search.fill('')
  await feed.getByTitle('最新消息').click()
  await at(-1)
  assert.equal(await messages.count(), 60)
  await feed.getByTitle('查看引用原文 1').click()
  await at(85)
  assert.equal(await messages.count(), 60)

  // Scroll far enough in both directions to also discard the opposite page.
  for (const forward of [true, true, true, true, false, false, false]) {
    const anchor = await feed.evaluate((root, forward) => {
      root.scrollTop = forward ? root.scrollHeight - root.clientHeight - 250 : 250
      const nodes = root.querySelectorAll('.message-body')
      const node = nodes[forward ? nodes.length - 1 : 0]
      return { seq: node.dataset.quoteSource, top: node.getBoundingClientRect().top }
    }, forward)
    await p.waitForFunction(({ forward, seq }) => {
      const nodes = document.querySelectorAll('.timeline .message-body')
      return nodes[forward ? nodes.length - 1 : 0].dataset.quoteSource !== seq
    }, { forward, seq: anchor.seq })
    const top = await feed.locator('[data-quote-source="' + anchor.seq + '"]').evaluate((el) => el.getBoundingClientRect().top)
    assert(Math.abs(top - anchor.top) < 2, 'Reading position moved after paging')
    assert((await messages.count()) <= 180)
  }

  await feed.getByTitle('最新消息').click()
  await at(-1)
  assert.equal(await messages.count(), 60)

  // Incoming messages stay below the reader, then follow the end again.
  await feed.evaluate((el) => (el.scrollTop = 750))
  await feed.getByTitle('最新消息').waitFor()
  rows.push(s.post(room, 'me', '另一台设备发来的消息'))
  await feed.getByText('另一台设备发来的消息').waitFor()
  assert(Math.abs((await feed.evaluate((el) => el.scrollTop)) - 750) < 2)
  await feed.getByTitle('最新消息').click()
  await at(-1)
  rows.push(s.post(room, 'codex', '追加的回复'))
  await at(-1)
  assert.equal(await messages.count(), 60)
  assert.deepEqual(errors, [])
  console.log('Long conversations, search, quotes, paging and scroll restoration OK')
} finally {
  await browser.close()
  app.server.close()
  app.server.closeAllConnections()
  s.db.close()
  rmSync(folder, { recursive: true, force: true })
}
