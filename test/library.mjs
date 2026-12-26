import { registerFixtures } from './fixtures.mjs'
import { chromium } from 'playwright'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { backups } from '../server/backup.mjs'
import { describeCall } from '../server/permissions.mjs'
import { agentSessions } from '../server/sessions.mjs'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'

// Keeping conversations in order, and carrying on when something is in the way.
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'okh-library-')))
const path = join(folder, 'notes')
mkdirSync(path)
execFileSync('git', ['init', '-q'], { cwd: path })
writeFileSync(join(path, 'store.js'), 'export const save = () => {}\n')
const project = { id: 'p', main: true, name: 'Notes', branch: 'main', repo: 'notes', path }
const agents = [
  { id: 'codex', name: 'Codex', models: [{ id: 'm', label: 'Model' }], model: 'm' },
  { id: 'antigravity', name: 'Antigravity', models: [{ id: 'g', label: 'Gemini' }], model: 'g' },
  { id: 'dsh', name: 'DeepSeek', models: [{ id: 'd', label: 'DeepSeek' }], model: 'd' },
]
const s = database(folder)
registerFixtures(s, [project])
let serial = 0
const asked = []
// Codex has run out of quota. The others answer, and write when asked to.
const open = async (provider, { sandbox, cwd }) => ({
  id: provider + '-' + ++serial,
  mode: sandbox === 'ask' ? 'default' : 'plan',
  resumable: true,
  alive: () => true,
  cancel: async () => {},
  close: async () => {},
  async prompt({ text, approve }) {
    asked.push({ provider, sandbox, text })
    if (provider === 'codex') throw Error("You've hit your usage limit. Try again later.")
    if (!approve) return '离线时先写进本地队列，联网后再同步。'
    const write = describeCall(cwd, {
      title: 'write', kind: 'other',
      rawInput: { file_path: 'queue.js', content: 'export const queue = []\n', justification: '新建离线队列' },
    })
    if ((await approve(write)) !== 'allow') return '没有得到允许，文件没有改。'
    writeFileSync(join(cwd, 'queue.js'), 'export const queue = []\n')
    const run = describeCall(cwd, { kind: 'execute', rawInput: { CommandLine: 'node --check queue.js', BypassSandbox: true } })
    return (await approve(run)) === 'allow' ? '已新建并检查 `queue.js`。' : '已新建 `queue.js`，没有运行检查。'
  },
})
const gates = new Map()
const copies = backups(s)
const app = web(s, resolve('dist'), {
  load: async () => ({ projects: [project], agents }),
  sessions: agentSessions(s, { open }),
  copies,
  ask: async (id, prompt) => {
    if (prompt.includes('任务')) await new Promise((ok) => gates.set(id, ok))
    return id + ' 查完了。'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const port = app.server.address().port
const browser = await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const errors = []
const snap = async (p, n) => {
  if (!process.env.OKH_SHOTS) return
  await delay(200)
  await p.screenshot({ path: join(process.env.OKH_SHOTS, n + '.png') })
}
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  p.setDefaultTimeout(6500)
  p.on('pageerror', (err) => errors.push(err.message))
  await p.goto('http://127.0.0.1:' + port + '/#' + ticket(s))
  await p.getByText('本机在线').waitFor()
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const local = { local: true }
  const create = (topic, member = 'antigravity', more = { project: 'p' }) =>
    app.engine.action('create', { kind: 'chat', topic, members: [member], ...more }, local).id
  const heading = (name) => p.locator('.center').getByRole('heading', { name, exact: true }).waitFor()
  const show = async (id) => {
    await p.waitForFunction((id) => {
      window.dispatchEvent(new CustomEvent('okh-open', { detail: id }))
      return localStorage.room === id
    }, id)
    await heading(s.room(id).topic)
  }
  const box = p.locator('.center .box textarea')
  const more = async (name) => {
    await p.getByRole('button', { name: '更多操作' }).click()
    await p.locator('[aria-label="更多操作"]').getByRole('button', { name, exact: true }).click()
  }

  // Out of quota: hand the same question to another member.
  const first = create('离线保存', 'codex')
  app.engine.action('post', { id: first, body: '断网时怎么保存笔记？', access: 'read-only' }, local)
  await show(first)
  const notice = p.locator('.notice')
  await notice.getByText(/额度/).waitFor()
  await notice.getByRole('button', { name: '换人接着做' }).click()
  await p.getByText('把没答完的要求交给').waitFor()
  await snap(p, 'hand-over')
  await p.getByRole('button', { name: 'Antigravity', exact: true }).last().click()
  await p.getByText('离线时先写进本地队列').waitFor()
  assert.equal(asked.at(-1).provider, 'antigravity')
  assert.equal(asked.at(-1).sandbox, 'read-only')
  assert.match(asked.at(-1).text, /断网时怎么保存笔记/)
  assert.equal(await notice.count(), 0)

  // Each write and command waits for a click.
  await p.getByTitle('选择访问权限').click()
  await p.getByRole('button', { name: /逐项审批/ }).click()
  await box.fill('把队列写出来')
  await box.press('Enter')
  const card = p.locator('.codex-approval')
  await card.getByText('允许修改文件？').waitFor()
  await card.getByText('+export const queue = []').waitFor()
  assert(!existsSync(join(path, 'queue.js')))
  await p.locator('nav').getByRole('heading', { name: '等待审批' }).waitFor()
  await snap(p, 'approval-file')
  await card.getByRole('button', { name: '允许一次' }).click()
  await card.getByText('node --check queue.js').waitFor()
  await card.getByText(/离开沙箱/).waitFor()
  await snap(p, 'approval-command')
  await card.getByRole('button', { name: '拒绝' }).click()
  await p.getByText('没有运行检查').waitFor()
  assert.equal(await card.count(), 0)
  assert(existsSync(join(path, 'queue.js')))
  await p.getByText('这一轮改了 1 个文件').waitFor()

  // Branch from a question: the copy stops before it and the text comes back.
  const question = p.locator('.message.mine').first()
  await question.hover()
  await question.getByRole('button', { name: '从这里分叉，重新提问' }).click()
  await heading('离线保存 · 分叉')
  assert.equal(await box.inputValue(), '断网时怎么保存笔记？')
  assert.equal(await p.locator('.message').count(), 0)
  await snap(p, 'branch')
  await p.getByRole('button', { name: '查看原对话' }).click()
  await heading('离线保存')
  const answer = p.locator('.message.answer').first()
  await answer.hover()
  await answer.getByRole('button', { name: '从这里分叉', exact: true }).click()
  await p.getByText('分叉自「离线保存」').waitFor()
  await p.locator('.message.answer').getByText('离线时先写进本地队列').waitFor()

  // Jump between conversations without the mouse.
  await show(first)
  create('路线规划', 'dsh')
  await p.keyboard.press(mod + '+KeyK')
  const switcher = p.locator('dialog.switcher')
  await switcher.waitFor()
  await switcher.getByText('路线规划').waitFor()
  await snap(p, 'switcher')
  await p.keyboard.type('deepseek 路线')
  await p.waitForFunction(() => document.querySelectorAll('.switcher li').length === 1)
  await p.keyboard.press('Enter')
  await heading('路线规划')
  await switcher.waitFor({ state: 'detached' })
  await p.keyboard.press(mod + '+Shift+KeyO')
  await p.locator('.welcome textarea').waitFor()
  assert(await p.locator('.welcome textarea').evaluate((el) => el === document.activeElement))
  await p.keyboard.press(mod + '+Backslash')
  await p.locator('nav').waitFor({ state: 'detached' })
  await p.keyboard.press(mod + '+Backslash')
  await p.locator('nav').waitFor()

  // Export, archive, and move back by writing again.
  await show(first)
  const [file] = await Promise.all([p.waitForEvent('download'), more('导出为 Markdown')])
  assert.equal(file.suggestedFilename(), '离线保存.md')
  const text = readFileSync(await file.path(), 'utf8')
  assert.match(text, /# 离线保存[\s\S]*断网时怎么保存笔记[\s\S]*离线时先写进本地队列/)
  const entry = p.locator('nav .children').getByRole('button', { name: '离线保存', exact: true })
  await entry.waitFor()
  await more('归档')
  await p.getByText('已归档，不在侧栏显示').waitFor()
  await show(create('草稿', 'dsh'))
  await entry.waitFor({ state: 'detached' })
  const search = p.getByPlaceholder('搜索标题和聊天内容')
  await search.fill('离线保存')
  await entry.getByText('已归档').waitFor()
  await search.fill('')
  await show(first)
  await box.fill('还有别的办法吗')
  await box.press('Enter')
  await p.getByText('已归档，不在侧栏显示').waitFor({ state: 'detached' })
  // The choice is remembered for this conversation, so it asks again.
  await card.getByRole('button', { name: '拒绝' }).click()
  await p.getByText('没有得到允许，文件没有改').waitFor()

  // Delete asks first, keeps it for a while, and can be undone.
  // An answer is still being wrapped up for a moment after it appears.
  while (app.engine.running.size) await delay(20)
  await show(first)
  await more('删除…')
  await p.getByText('30 天内可以恢复').waitFor()
  await snap(p, 'delete')
  await p.getByRole('button', { name: '确认删除' }).click()
  await p.locator('.welcome').waitFor()
  assert(!s.get('room:' + first))
  await p.keyboard.press(mod + '+KeyK')
  await p.keyboard.type('整理')
  await p.keyboard.press('Enter')
  const sheet = p.locator('.library')
  await sheet.getByText('路线规划').waitFor()
  await snap(p, 'library')
  await sheet.getByRole('button', { name: /最近删除/ }).click()
  await sheet.getByText('离线保存', { exact: true }).click()
  await snap(p, 'library-deleted')
  await sheet.getByRole('button', { name: '恢复', exact: true }).click()
  await sheet.getByText('已恢复 1 条').waitFor()
  assert(s.get('room:' + first))
  await sheet.getByRole('button', { name: '全部对话' }).click()
  await sheet.getByRole('searchbox').fill('分叉')
  await sheet.getByLabel('全选').check()
  await sheet.getByRole('button', { name: '删除', exact: true }).click()
  await sheet.getByRole('button', { name: '确认删除 2 条' }).click()
  await sheet.getByText('已删除 2 条').waitFor()
  await sheet.getByRole('button', { name: /最近删除/ }).click()
  await sheet.getByLabel('全选').check()
  await sheet.getByRole('button', { name: '永久删除' }).click()
  await sheet.getByRole('button', { name: '确认永久删除 2 条' }).click()
  await sheet.getByText('已永久删除 2 条').waitFor()
  assert.equal(s.list('trash:').length, 0)
  await p.keyboard.press('Escape')

  // A backup brings back what was there, and the page follows.
  await p.keyboard.press(mod + '+Comma')
  const saved = p.locator('.backup-settings')
  await saved.getByRole('button', { name: '立即备份' }).click()
  await saved.getByText(/最近一次/).waitFor()
  await p.keyboard.press('Escape')
  const late = create('备份之后', 'dsh')
  await show(late)
  await heading('备份之后')
  await p.keyboard.press(mod + '+Comma')
  await saved.getByText(/查看和恢复/).click()
  await saved.getByRole('button', { name: '恢复到这一份' }).click()
  await saved.getByText('换之前会再备份一次').scrollIntoViewIfNeeded()
  await snap(p, 'backups')
  await saved.getByRole('button', { name: '确认恢复' }).click()
  await p.locator('.welcome').waitFor()
  await p.getByText('本机在线').waitFor()
  assert(!s.get('room:' + late))
  assert(s.get('room:' + first))
  assert.deepEqual((await copies.list()).map((v) => v.kind).sort(), ['before', 'manual'])

  // Reading tasks of different members run side by side.
  const group = app.engine.action(
    'create',
    { kind: 'meeting', group: true, topic: '同步方案', members: ['codex', 'antigravity', 'dsh'], project: 'p' },
    local,
  ).id
  const plan = s.post(s.room(group), 'codex', '先调研，再写。')
  s.set('detail:' + plan.seq, { round: 1 })
  await show(group)
  await p.getByRole('button', { name: '让团队开工' }).click()
  await p.getByRole('button', { name: '自己写' }).click()
  for (const [i, [title, target]] of [['查接口', 'antigravity'], ['查竞品', 'dsh'], ['写总结', 'antigravity']].entries()) {
    if (i) await p.locator('.add-task').click()
    await p.getByLabel('任务 ' + (i + 1) + ' 标题').fill(title)
    await p.getByLabel('任务 ' + (i + 1) + ' 负责人').selectOption(target)
  }
  const pair = p.getByLabel('和上一项同时进行')
  assert.equal(await pair.count(), 2)
  await pair.first().check()
  // The same member cannot do two things at once.
  assert(await pair.nth(1).isDisabled())
  await p.getByLabel('全部完成后验收').uncheck()
  await p.getByText('勾选的只读任务同时进行').waitFor()
  await snap(p, 'team-together')
  await p.getByRole('button', { name: '开始执行' }).click()
  // The steps are listed above the composer and in the details.
  const steps = p.locator('.team-steps').first()
  await steps.locator('li.running').nth(1).waitFor()
  assert.equal(await steps.locator('li.running').count(), 2)
  await p.getByText('正在执行「查接口」').waitFor()
  await p.getByText('正在执行「查竞品」').waitFor()
  await snap(p, 'team-running')
  for (const member of ['antigravity', 'dsh']) gates.get(member)()
  gates.delete('antigravity')
  await p.getByText('正在执行「写总结」').waitFor()
  for (let i = 0; i < 100 && !gates.has('antigravity'); i++) await delay(20)
  gates.get('antigravity')()
  await p.getByText('团队已完成分工').waitFor()

  // A long conversation opens at its end and adds older messages on demand.
  const long = create('长对话', 'dsh')
  for (let i = 0; i < 150; i++) s.post(s.room(long), i % 2 ? 'dsh' : 'me', '第 ' + i + ' 条')
  await show(long)
  await p.getByText('第 149 条').waitFor()
  assert(await p.locator('.message').count() <= 60)
  await p.locator('.timeline').evaluate((el) => (el.scrollTop = 600))
  await snap(p, 'long')

  // Nothing overflows on a narrow window, and dark mode is readable.
  for (const [theme, width] of [['light', 1280], ['dark', 390]]) {
    await p.evaluate((theme) => (localStorage.theme = theme), theme)
    await p.setViewportSize({ width, height: 800 })
    await p.reload()
    await show(first)
    await heading('离线保存')
    await p.keyboard.press(mod + '+KeyK')
    await switcher.waitFor()
    await snap(p, 'switcher-' + theme)
    await p.keyboard.type('整理')
    await p.keyboard.press('Enter')
    await sheet.getByText('路线规划').waitFor()
    await snap(p, 'library-' + theme)
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
    assert(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await p.keyboard.press('Escape')
  }
  assert.deepEqual(errors, [])
  console.log('Conversations and approvals OK')
} finally {
  await browser.close()
  app.server.close()
  app.server.closeAllConnections()
  s.db.close()
  rmSync(folder, { recursive: true, force: true })
}
