import { chromium, webkit } from 'playwright'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'
import { rememberLocal } from '../server/projects.mjs'

const dir = mkdtempSync(join(tmpdir(), 'discussion-ui-'))
const s = database(dir)
const folder = join(dir, '纸飞机')
mkdirSync(folder)
const project = await rememberLocal(s, folder)
const models = ['GPT-6.3 Astra', 'Gemini Neon', 'DeepSeek V4', 'HY Flash']
const agents = ['codex', 'antigravity', 'dsh', 'workbuddy'].map((id, i) => ({
  id,
  name: ['Codex', 'Antigravity', 'DeepSeek', 'WorkBuddy'][i],
  model: 'primary',
  native: false,
  models: [
    {
      id: 'primary',
      label: models[i],
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high', 'max'].map((value) => ({ value })),
    },
  ],
}))
const seen = [],
  errors = []
const r = s.create({ topic: '整理发布前的清单', project: project.id, members: ['codex'], kind: 'chat' })
const original =
  '# Files pasted by the user:\n\n## "移动端...": /sample/path/发布计划.md\n\n## My request:\n## 发版确认\n\n请核对 **离线编辑** 和 \x60同步\x60。\n\n- [x] 已测桌面端\n- [ ] 再测手机端'
s.post(r, 'me', original)
const message = s.post(r, 'codex', '先保留两份草稿，在冲突提示中让用户选择。:codex-annotation{index="1"}')
r.origin = { source: 'codex', through: message.seq }
s.save(r)
const app = web(s, resolve('dist'), {
  load: async () => ({ online: false, orcaDisabled: true, agents, projects: [] }),
  historyList: async () => ({ items: [] }),
  ask: async (id, prompt, model, signal, delta, list, effort, opts) => {
    seen.push([id, effort])
    if (!opts) return '## 共同结论\n\n保留两个版本。'
    const record = { id: 'test', type: 'commandExecution', command: 'never show this' }
    const discussion = prompt.includes('群聊成员：')
    if (!discussion) opts.meter.tools.codex(record, false)
    await new Promise((resolve) => setTimeout(resolve, 180))
    if (!discussion) opts.meter.tools.codex({ ...record, exitCode: 0 }, true)
    if (prompt.includes('点名回应')) return '我同意保留两个版本。建议把 **版本冲突** 加入多端测试。'
    return id === 'codex'
      ? '### 写入时核对版本\n在事务里检查版本号。只让基于 **最新版本** 的编辑保存。旧稿另存为冲突副本，供用户比较。'
      : '### 提醒另一扇窗口\n保存成功后用 \x60BroadcastChannel\x60 通知其他窗口。如果对方还有未保存的草稿，先显示差异，再让用户选择合并方式。'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const prefix = process.env.OKH_SHOTS
if (prefix) mkdirSync(prefix, { recursive: true })
const create = async (id, mode = 'dark') => {
  const p = await browser.newPage({ viewport: { width: 1440, height: 890 } })
  p.setDefaultTimeout(9000)
  p.on('pageerror', (e) => errors.push(e.message))
  await p.addInitScript(
    ([id, mode]) => {
      localStorage.theme = mode
      localStorage.room = id || ''
    },
    [id, mode],
  )
  await p.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  await p.locator('textarea').waitFor()
  return p
}
async function snap(p, name, selector) {
  if (!prefix) return
  const capture = selector ? p.locator(selector) : p
  await capture.screenshot({ path: join(prefix, name + '.png') })
}
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click()
const fit = async (p, what) =>
  assert(
    await p
      .locator(what)
      .evaluateAll((els) => els.length > 0 && els.every((e) => e.clientWidth + 2 >= e.scrollWidth)),
    what + ' overflow',
  )
const p = await create(r.id)
try {
  const bubble = p.locator('.mine .message-body')
  assert.equal(await bubble.locator('h2').innerText(), '发版确认')
  assert.equal(await bubble.locator('strong').innerText(), '离线编辑')
  assert.equal(await bubble.locator('code').innerText(), '同步')
  assert.equal(await bubble.locator('li').count(), 2)
  assert.equal(await bubble.locator('.history-file span').innerText(), '发布计划.md')
  assert.doesNotMatch(
    await p.locator('.timeline').innerText(),
    /codex-annotation|My request|sample|Files pasted|\*\*/,
  )
  assert.equal(s.read(r.id)[0].body, original)
  assert((await bubble.boundingBox()).x > (await p.locator('.answer .message-body').boundingBox()).x)
  await snap(p, 'markdown')
  await p.locator('.box textarea').fill('还有什么风险？')
  await click(p, '发送')
  await p.locator('.tool-activity summary').click()
  await p.locator('.tool-activity li').getByText('完成').waitFor()
  assert.doesNotMatch(await p.locator('.timeline').innerText(), /never show/)
  assert.equal(s.room(r.id).usage.via, 'Codex')
  await click(p, '新建本地 Bot')
  const form = p.locator('.persona-form')
  await form.locator('[name=name]').fill('架构评审')
  await form.locator('[name=role]').fill('检查数据迁移与同步方案，给出可复现的验证步骤。')
  await form.getByLabel('Codex 推理强度').selectOption('high')
  assert.match(await form.locator('.pick-effort option:checked').innerText(), /High/)
  await snap(p, 'persona', 'dialog')
  await p.setViewportSize({ width: 390, height: 760 })
  await fit(p, 'dialog,.persona-form,.runtime-fields')
  await snap(p, 'persona-small')
  await p.setViewportSize({ width: 1440, height: 890 })
  await click(p, '保存')
  await p.getByRole('button', { name: '架构评审', exact: true }).waitFor()
  await p.locator('nav').getByRole('button', { name: '新群聊', exact: true }).click()
  await p.getByRole('button', { name: '更多群聊选项', exact: true }).click()
  const group = p.locator('.group-form')
  assert.equal(await group.locator('.choices input:checked').count(), 2)
  assert.doesNotMatch(await group.innerText(), /Claude/)
  const localBot = group.getByLabel('架构评审')
  assert.equal(await localBot.isChecked(), false)
  await localBot.check()
  await group.getByText(/本地 Bot 的职责和记忆/).waitFor()
  await localBot.uncheck()
  await group.locator('[name=topic]').fill('两个窗口同时编辑时，怎样保护草稿？')
  await group.getByLabel('Antigravity 推理强度').selectOption('max')
  await snap(p, 'group-form', 'dialog')
  await p.setViewportSize({ width: 375, height: 765 })
  await fit(p, 'dialog,.group-form,.choices,.choices .row')
  await snap(p, 'group-small')
  await p.setViewportSize({ width: 1440, height: 890 })
  await click(p, '创建群聊')
  await p.locator('.empty-group').waitFor()
  const id = s.rooms().find((room) => room.group).id
  const other = await create(id, 'light')
  await p.locator('.box textarea').fill('如果两个窗口同时编辑一份草稿，**旧版本覆盖新版本** 的问题怎么解决？')
  await click(p, '发送')
  await p.locator('.answer .speaker').nth(1).waitFor()
  await other.locator('.answer .speaker').nth(1).waitFor()
  assert.equal(seen.find((entry) => entry[0] === 'antigravity')[1], 'max')
  assert.equal(await p.locator('.tool-activity').count(), 0)
  await snap(p, 'discussion')
  await snap(other, 'discussion-light')
  await click(p, '互评')
  await p.locator('.speaker').nth(3).waitFor()
  assert.equal(s.read(id).filter((m) => m.review).length, 2)
  await p.locator('.box textarea').fill('@Codex 如何验证？')
  await click(p, '发送')
  await p.locator('.speaker').nth(4).waitFor()
  assert.equal(s.read(id).at(-1).author, 'codex')
  await p.setViewportSize({ width: 375, height: 724 })
  await fit(p, '.center,.box,.tools,.stream')
  await snap(p, 'discussion-mobile')
  await p.setViewportSize({ width: 1440, height: 890 })
  await click(p, '结束群聊')
  await click(p, '结束并生成纪要')
  await other.locator('.timeline .summary').waitFor()
  assert.equal(s.room(id).state, 'closed')
  assert.deepEqual(errors, [])
  console.log(
    'Offline two-window group, imported Markdown, English effort, tool activity and local persona passed',
  )
} catch (e) {
  console.log(errors)
  await snap(p, 'discussion-error')
  throw e
} finally {
  await browser.close()
  app.server.close()
  s.db.close()
  rmSync(dir, { recursive: true, force: true })
}
