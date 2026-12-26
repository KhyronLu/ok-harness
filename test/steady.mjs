import { registerFixtures } from './fixtures.mjs'
import { chromium } from 'playwright'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
import { database } from '../server/store.mjs'
import { updates } from '../server/updates.mjs'
import { web, ticket } from '../server/web.mjs'

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'okh-steady-')))
const path = join(folder, 'notes')
mkdirSync(path)
const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: path })
const file = join(path, 'store.js')
const original = 'export const save = () => {}\n'
git('init', '-q')
writeFileSync(file, original)
git('add', '.')
git('commit', '-qm', 'init')
const project = { id: 'p', main: true, name: 'Notes', branch: 'main', repo: 'notes', path }
const agents = [{ id: 'codex', name: 'Codex', models: [{ id: 'm', label: 'Model' }], model: 'm' }]
const s = database(folder)
registerFixtures(s, [project])
const options = {
  load: async () => ({ projects: [project], agents }),
  releases: updates(s, {
    auto: false,
    get: async () => ({ ok: true, json: async () => ({ tag_name: 'v99.1.0' }) }),
  }),
  ask: async (_id, prompt, _m, _sig, _d, _l, _e, { sandbox } = {}) => {
    if (sandbox === 'workspace-write') {
      writeFileSync(file, 'export const save = (x) => queue.push(x)\n')
      writeFileSync(join(path, 'queue.js'), 'export const queue = []\n')
    }
    return prompt.includes('地图') ? '地图用不到队列。' : '在 `store.js` 加入了离线队列，断网时先存本地。'
  },
}
let app
async function serve(port = 0) {
  app = web(s, resolve('dist'), options)
  await app.refresh()
  await new Promise((ok) => app.server.listen(port, '127.0.0.1', ok))
  return app.server.address().port
}
const down = () =>
  new Promise((ok) => {
    app.server.close(ok)
    app.server.closeAllConnections()
  })
const port = await serve()
const browser = await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const errors = []
const snap = async (p, n) => {
  if (process.env.OKH_SHOTS) await p.screenshot({ path: join(process.env.OKH_SHOTS, n + '.png') })
}
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  p.setDefaultTimeout(6500)
  p.on('pageerror', (err) => errors.push(err.message))
  const create = (topic) =>
    app.engine.action('create', { kind: 'chat', topic, members: ['codex'], project: 'p', models: { codex: 'm' } }, { local: true }).id
  // A notification can launch the Mac app, then arrive while the page is
  // waiting for its very first state. Only the last click should win.
  const initial = create('上次的对话')
  const notified = create('通知里的对话')
  await p.route('**/api/state', async (route) => {
    const response = await route.fetch()
    await p.evaluate((ids) => {
      for (const id of ids) {
        localStorage.room = id
        window.dispatchEvent(new CustomEvent('okh-open', { detail: id }))
      }
    }, [initial, notified])
    await route.fulfill({ response })
  }, { times: 1 })
  await p.goto('http://127.0.0.1:' + port + '/#' + ticket(s))
  await p.getByText('本机在线').waitFor()
  await p.getByRole('heading', { name: '通知里的对话' }).waitFor()
  const show = (id) =>
    p.waitForFunction((id) => {
      window.dispatchEvent(new CustomEvent('okh-open', { detail: id }))
      return localStorage.room === id
    }, id)
  const id = create('离线保存')
  const other = create('路线')
  app.engine.action('post', { id: other, body: '地图要不要离线' }, { local: true })
  app.engine.action('post', { id, body: '让笔记断网也能保存', access: 'workspace-write' }, { local: true })
  await show(id)

  // Undo what one answer changed, and take that back.
  const card = p.locator('.turn-changes')
  await card.getByText('这一轮改了 2 个文件').waitFor()
  await card.getByText('查看文件').click()
  await card.getByText('queue.js').waitFor()
  await card.getByRole('button', { name: '撤销这轮改动' }).click()
  await card.getByText('退回到这一轮开始前').waitFor()
  await snap(p, 'undo-confirm')
  await card.getByRole('button', { name: '取消' }).click()
  assert.notEqual(readFileSync(file, 'utf8'), original)
  await card.getByRole('button', { name: '撤销这轮改动' }).click()
  await card.getByRole('button', { name: '确认撤销' }).click()
  await card.getByText('已撤销这一轮的 2 个文件').waitFor()
  assert.equal(readFileSync(file, 'utf8'), original)
  await card.getByRole('button', { name: '恢复这些改动' }).click()
  await card.getByRole('button', { name: '确认恢复' }).click()
  await card.getByText('这一轮改了 2 个文件').waitFor()
  assert.match(readFileSync(file, 'utf8'), /queue\.push/)
  // A later edit is never overwritten, and the reason names the file.
  writeFileSync(file, 'mine\n')
  await card.getByRole('button', { name: '撤销这轮改动' }).click()
  await card.getByRole('button', { name: '确认撤销' }).click()
  await p.getByText(/后来又被改过.*store\.js/).waitFor()
  assert.equal(readFileSync(file, 'utf8'), 'mine\n')

  // Search inside messages and jump to the one that was found.
  for (let i = 0; i < 40; i++) s.post(s.room(other), i % 2 ? 'codex' : 'me', '填充内容 ' + i + '\n\n' + '一行\n\n'.repeat(6))
  const search = p.getByPlaceholder('搜索标题和聊天内容')
  await search.fill('地图 离线')
  const hit = p.locator('.message-result')
  await hit.first().waitFor()
  assert.equal(await hit.count(), 1)
  assert.deepEqual(await hit.locator('mark').allTextContents(), ['地图', '离线'])
  await snap(p, 'search')
  await hit.click()
  await p.getByRole('heading', { name: '路线' }).waitFor()
  const found = p.locator('.center').getByText('地图要不要离线')
  await found.waitFor()
  await p.waitForFunction((el) => {
    const { top, bottom } = el.getBoundingClientRect()
    return top >= 0 && bottom <= innerHeight
  }, await found.elementHandle())
  await search.fill('没有这样的内容')
  await p.getByText('聊天内容里没有找到').waitFor()
  await search.fill('')

  // The new version is offered, never installed, and can be dismissed.
  await p.getByRole('button', { name: '设置', exact: true }).click()
  await p.getByText('当前 ' + pkg.version).waitFor()
  await p.getByRole('button', { name: '现在检查' }).click()
  await p.getByRole('link', { name: '可以更新到 99.1.0' }).waitFor()
  await p.getByText('有新版本时提醒我').scrollIntoViewIfNeeded()
  await snap(p, 'update-settings')
  await p.keyboard.press('Escape')
  const release = p.locator('.new-version')
  await release.getByText('新版本 99.1.0').waitFor()
  assert.equal(
    await release.getByRole('link').getAttribute('href'),
    'https://github.com/KhyronLu/ok-harness/releases/tag/v99.1.0',
  )
  await snap(p, 'new-version')
  await release.getByRole('button', { name: '这一版不再提醒' }).click()
  await release.waitFor({ state: 'detached' })

  // Unsent text survives a reload and stays with its conversation.
  const box = p.locator('.center .box textarea')
  await box.fill('还没发出去的话')
  await p.reload()
  await p.getByText('本机在线').waitFor()
  await p.waitForFunction(() => document.querySelector('.center .box textarea')?.value === '还没发出去的话')
  await show(id)
  assert.equal(await box.inputValue(), '')
  await show(other)
  assert.equal(await box.inputValue(), '还没发出去的话')

  // The service stops: a hint appears after a while, then the page recovers.
  await p.evaluate(() => (window.marker = 1))
  await p.clock.install()
  await down()
  await p.clock.runFor(4000)
  assert.equal(await p.locator('.service-notice').count(), 0)
  for (let i = 0; i < 12 && !(await p.locator('.service-notice').count()); i++) await p.clock.runFor(3000)
  await p.locator('.service-notice').getByText('后台服务还没有恢复').waitFor()
  await snap(p, 'offline-notice')
  await serve(port)
  for (let i = 0; i < 12 && (await p.locator('.service-notice').count()); i++) {
    await p.clock.runFor(3000)
    await new Promise((ok) => setTimeout(ok, 60))
  }
  assert.equal(await p.locator('.service-notice').count(), 0)
  assert.equal(await p.evaluate(() => window.marker), 1)

  // A page from another version loads the matching one once, never in a loop.
  let loads = 0
  await p.close()
  const q = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  q.setDefaultTimeout(6500)
  q.on('load', () => loads++)
  await q.route('**/api/state', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), version: '99.0.0' } })
  })
  await q.goto('http://127.0.0.1:' + port + '/#' + ticket(s))
  await q.getByText('本机在线').waitFor()
  await new Promise((ok) => setTimeout(ok, 1500))
  assert.equal(loads, 2)

  await q.unrouteAll({ behavior: 'ignoreErrors' })
  await q.setViewportSize({ width: 390, height: 780 })
  await q.emulateMedia({ colorScheme: 'dark' })
  await q.evaluate((id) => (localStorage.room = id), id)
  await q.reload()
  await q.locator('.turn-changes').scrollIntoViewIfNeeded()
  await q.locator('.turn-changes').getByRole('button', { name: '撤销这轮改动' }).click()
  assert.ok(await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await snap(q, 'undo-narrow')
  assert.deepEqual(errors, [])
  console.log('Undo and restore, message search, update notice, kept drafts, offline hint and one matching reload passed')
} finally {
  await browser.close()
  await down()
  s.db.close()
  rmSync(folder, { recursive: true, force: true })
}
