import { registerFixtures } from './fixtures.mjs'
import { chromium } from 'playwright'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import pkg from '../package.json' with { type: 'json' }
import { recordFailure } from '../server/failures.mjs'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'okh-review-')))
const path = join(folder, 'notes')
mkdirSync(path)
const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: path })
git('init', '-q')
writeFileSync(join(path, 'store.js'), 'export const save = () => {}\n')
git('add', '.')
git('commit', '-qm', 'init')
const project = { id: 'p', main: true, name: 'Notes', branch: 'main', repo: 'notes', path }
const agents = ['codex', 'antigravity', 'dsh'].map((id, i) => ({
  id,
  name: ['Codex', 'Antigravity', 'DeepSeek'][i],
  models: [{ id: 'm', label: 'Model' }],
  model: 'm',
}))
const s = database(folder)
registerFixtures(s, [project])
s.set('last-members', { version: pkg.version, agents, clients: [] })
recordFailure(s, Object.assign(Error('x'), { status: 502, detail: 'You have hit your usage limit' }), {
  member: 'codex', model: 'm', phase: 'chat', channel: 'direct',
})
const calls = []
const jobs = []
let login = 'off'
let hold = null
const detected = Promise.withResolvers()
const app = web(s, resolve('dist'), {
  remember: true,
  load: () => detected.promise,
  system: {
    notify: async (v) => jobs.push(v),
    status: async () => 'allowed',
    login: async (action) => (action === 'status' ? login : (login = action === 'on' ? 'enabled' : 'off')),
  },
  ask: async (id, prompt, _m, signal, _d, _l, _e, options = {}) => {
    calls.push([id, options.sandbox, prompt])
    if (hold)
      await new Promise((ok, no) => {
        hold = ok
        signal.addEventListener('abort', () => no(Error('aborted')), { once: true })
      })
    else await wait(80)
    if (!prompt.includes('请独立审查')) {
      if (options.sandbox === 'workspace-write') writeFileSync(join(path, 'store.js'), 'export const save = (x) => queue.push(x)\n')
      return '**做了什么**：在 `store.js` 加入离线队列，断网时先存本地，联网后按顺序回放。'
    }
    return id === 'antigravity'
      ? '1. **`store.js:1`** 用到的 `queue` 没有定义，第一次保存就会报错。\n2. 没有处理重复回放。\n\n审查结论：需要修改'
      : '没有发现问题，改动满足要求。\n\n审查结论：通过'
  },
})
const checking = app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const errors = []
const snap = async (p, n) => {
  if (process.env.OKH_SHOTS) await p.screenshot({ path: join(process.env.OKH_SHOTS, n + '.png') })
}
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  p.setDefaultTimeout(6500)
  p.on('pageerror', (err) => errors.push(err.message))
  // Members known from last time are usable while they are checked again.
  await p.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  await p.getByText('正在检测成员…').waitFor()
  await p.locator('.box textarea').waitFor()
  detected.resolve({ projects: [project], agents })
  await checking
  await p.getByText('本机在线').waitFor()

  const { id } = app.engine.action(
    'create',
    { kind: 'chat', topic: '离线保存', members: ['codex'], project: 'p', models: { codex: 'm' } },
    { local: true },
  )
  const show = (id) =>
    p.waitForFunction((id) => {
      window.dispatchEvent(new CustomEvent('okh-open', { detail: id }))
      return localStorage.room === id
    }, id)
  await show(id)
  const box = p.locator('.center .box textarea')
  await box.fill('让笔记断网也能保存')
  await box.press('Enter')
  await p.getByText('加入离线队列').waitFor()
  const start = p.getByRole('button', { name: '让 Antigravity 审一下' })
  await start.waitFor()
  assert.deepEqual(jobs, [])
  writeFileSync(join(path, 'store.js'), 'export const save = (x) => queue.push(x)\n')
  hold = true
  await start.click()
  await p.getByText('正在只读审查…').waitFor()
  assert.equal(await p.getByRole('button', { name: /审一下/ }).count(), 0)
  await p.locator('.review-card').getByRole('button', { name: '停止' }).click()
  await p.getByText('审查已停止').waitFor()
  hold = null
  await start.click()
  const card = p.locator('.review-card.done.failed')
  await card.getByText('建议修改').waitFor()
  await card.getByText('没有处理重复回放').waitFor()
  assert.equal(await p.getByText('审查已停止').count(), 0)
  const [who, sandbox, prompt] = calls.at(-1)
  assert.deepEqual([who, sandbox], ['antigravity', 'read-only'])
  assert.match(prompt, /让笔记断网也能保存[\s\S]*\+export const save = \(x\)/)
  await snap(p, 'review-card')
  // Someone else can be asked too, and is remembered for next time.
  await p.getByRole('button', { name: '换一位审查' }).click()
  assert.equal(await p.getByRole('menuitem').count(), 2)
  await snap(p, 'review-menu')
  await p.getByRole('menuitem', { name: 'DeepSeek' }).click()
  await p.locator('.review-card.done.passed').getByText('没有发现问题').first().waitFor()
  await p.getByRole('button', { name: '让 DeepSeek 审一下' }).waitFor()
  // Nothing reached Codex yet: the user decides what to send on.
  assert.equal(s.recent(id, 9).length, 2)
  await card.getByRole('button', { name: '引用意见，让它修改' }).click()
  await p.locator('.draft-quotes [role=listitem]').waitFor()
  await card.getByRole('button', { name: '引用意见，让它修改' }).click()
  assert.equal(await p.locator('.draft-quotes [role=listitem]').count(), 1)
  await box.fill('按意见改')
  await box.press('Enter')
  for (let i = 0; i < 100 && s.recent(id, 9).length < 4; i++) await wait(30)
  assert.equal(calls.at(-1)[0], 'codex')
  assert.match(calls.at(-1)[2], /Antigravity 的审查意见[\s\S]*没有处理重复回放/)

  await p.getByRole('button', { name: '设置', exact: true }).click()
  const settings = p.locator('.system-settings')
  const notify = settings.getByRole('checkbox', { name: /通知我/ })
  const startup = settings.getByRole('checkbox', { name: /后台启动/ })
  assert.deepEqual([await notify.isChecked(), await startup.isChecked()], [true, false])
  await startup.click()
  await p.waitForFunction(() => document.querySelectorAll('.system-settings input:checked').length === 2)
  assert.equal(login, 'enabled')
  await notify.click()
  await p.waitForFunction(() => document.querySelectorAll('.system-settings input:checked').length === 1)
  assert.equal(s.get('notify'), false)
  await settings.getByText('失败记录 · 1').click()
  await settings.getByText('额度已用完或请求过于频繁').waitFor()
  await settings.scrollIntoViewIfNeeded()
  await snap(p, 'system-settings')
  await settings.getByRole('button', { name: '清空记录' }).click()
  await settings.getByText('失败记录 · 0').waitFor()
  await p.keyboard.press('Escape')

  await p.setViewportSize({ width: 390, height: 780 })
  await card.scrollIntoViewIfNeeded()
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await p.emulateMedia({ colorScheme: 'dark' })
  await snap(p, 'review-narrow')
  // The Mac app opens a clicked notification through this event.
  const other = app.engine.action('create', { kind: 'chat', topic: '另一个对话', members: ['codex'] }, { local: true })
  await show(other.id)
  await p.getByRole('heading', { name: '另一个对话' }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Remembered members, one-click review, stop, second reviewer, quoting back, settings and failure list passed')
} finally {
  await browser.close()
  app.server.close()
  rmSync(folder, { recursive: true, force: true })
}
