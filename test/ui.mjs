import { chromium } from 'playwright'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import { setTimeout as wait } from 'node:timers/promises'
const folder = mkdtempSync(join(tmpdir(), 'okh-ui-'))
const s = database(folder)
const inv = {
  online: true,
  projects: [{ id: 'id', main: true, name: '产品设计', branch: 'main', repo: 'demo' }],
  agents: ['Codex', 'Antigravity', 'DeepSeek', 'WorkBuddy'].map((name, i) => ({
    name,
    id: ['codex', 'antigravity', 'dsh', 'workbuddy'][i],
    models: [
      { id: 'test', label: ['GPT-6.3-Astra', 'Gemini 4 Neon', 'DeepSeek-V4.1-Flash', 'Hy4 flash'][i] },
    ],
    model: 'test',
    native: true,
  })),
}
const app = web(s, resolve('dist'), {
  load: async () => inv,
  ask: async (id, prompt) => {
    await wait(350)
    if (prompt.includes('仅返回 JSON 数组'))
      return JSON.stringify([
        { title: '验证离线保存', spec: '断网后编辑并重开', target: 'codex' },
        { title: '验证同步', spec: '连接后检查版本', target: 'antigravity' },
      ])
    if (prompt.includes('只做会议记录'))
      return '### 结论\n先做好离线体验。\n### 未决分歧\n同步方式待确认。\n### 待办与负责人\n- [ ] 整理产品文档（负责人待定）'
    return id === 'codex'
      ? '建议先验证两个核心流程。\n\n- **离线记录**。优先保证保存可靠，断网时也可以编辑。\n- **多端同步**。重连后显示同步状态，出现冲突时保留两个版本。\n\n第一版可以先聚焦本机使用，后续再逐步增加协作能力。'
      : '同意先验证离线体验。我建议把验收拆成两个场景。\n\n1. 编辑一条笔记后立即关闭窗口，再打开，确认内容完整。\n2. 两台设备同时修改同一条笔记，重连后能够比较两个版本。'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const url = 'http://127.0.0.1:' + app.server.address().port + '/'
const browser = await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const errors = []
const snap = async (p, n) => {
  if (process.env.OKH_SHOTS) await p.screenshot({ path: join(process.env.OKH_SHOTS, n + '.png') })
}
async function page(width, height) {
  const p = await browser.newPage({ viewport: { width, height } })
  p.setDefaultTimeout(6500)
  p.on('pageerror', (err) => errors.push(err.message))
  p.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await p.goto(url + '#' + ticket(s))
  await p.getByPlaceholder('输入消息…').waitFor()
  return p
}
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click()
try {
  const p = await page(1586, 992)
  await snap(p, 'home')
  await p.getByLabel('消息', { exact: true }).fill('测试单人会话')
  await click(p, '发送')
  await p.getByText('离线记录', { exact: true }).waitFor()
  await click(p, '置顶')
  await click(p, '新会议')
  await p.getByPlaceholder('这次要讨论什么？').fill('产品方案评审')
  await snap(p, 'create')
  await click(p, '开始会议')
  await p.getByText('同意先验证离线体验。', { exact: false }).first().waitFor()
  await click(p, '设置')
  await p.getByRole('checkbox', { name: '把会议显示在群聊中' }).uncheck()
  await click(p, '完成')
  await p.locator('nav section h4').filter({ hasText: '会议' }).waitFor()
  await click(p, '设置')
  await p.getByRole('checkbox', { name: '把会议显示在群聊中' }).check()
  await click(p, '完成')
  await p.locator('nav section h4').filter({ hasText: '群聊' }).waitFor()
  await click(p, '暂停会议')
  await click(p, '点名成员')
  await p.locator('.mentions button').first().click()
  assert((await p.locator('textarea').inputValue()).includes('@Codex'))
  await p.locator('textarea').fill('@Codex 请整理后续事项。')
  await click(p, '发送')
  await click(p, '继续会议')
  await click(p, '添加任务')
  await p.locator('input[name=title]').fill('细化产品方案文档')
  await click(p, '添加')
  await p.getByText('细化产品方案文档').waitFor()
  await p.getByText('下一轮').waitFor()
  await snap(p, 'meeting')
  await click(p, '拆分任务')
  await click(p, '确认草案 验证离线保存')
  assert.equal(await p.locator('textarea[name=spec]').inputValue(), '断网后编辑并重开')
  await click(p, '添加')
  await p.getByText('验证离线保存', { exact: true }).waitFor()
  await click(p, '邀请成员')
  await p.locator('input[name=member]').first().check()
  await click(p, '邀请')
  await p.locator('aside').getByText('DeepSeek', { exact: true }).first().waitFor()
  const m = await page(390, 844)
  await click(m, '打开侧栏')
  await m.locator('nav').getByText('产品方案评审').click()
  await m.getByText('请整理后续事项。', { exact: false }).waitFor()
  await snap(m, 'mobile')
  await click(m, '会话详情')
  await m.getByText('细化产品方案文档').click()
  await click(m, '收起详情')
  await click(p, '结束会议')
  await click(p, '结束并生成纪要')
  await m.getByText('先做好离线体验。').first().waitFor()
  await click(p, '设置')
  await click(p, '深色')
  await click(p, '完成')
  await p.locator('dialog').waitFor({ state: 'hidden' })
  await p.locator('.summary').waitFor()
  await snap(p, 'dark')
  await click(p, '新对话')
  const long = s.create({ topic: '长会话', members: ['codex'], kind: 'chat' })
  for (let i = 0; i < 60; i++) s.post(long, 'codex', '第 ' + i + ' 条测试消息。')
  await p.locator('nav').getByText('长会话').click()
  await p.locator('.message').last().waitFor()
  await p.locator('.timeline').evaluate((el) => (el.scrollTop = 380))
  await p.locator('textarea').fill('尚未发送的草稿')
  await p.locator('nav').getByText('产品方案评审').click()
  await p.getByText('会议已结束', { exact: false }).first().waitFor()
  await p.locator('nav').getByText('长会话').click()
  await p.locator('textarea').waitFor()
  assert.equal(await p.locator('textarea').inputValue(), '尚未发送的草稿')
  assert(Math.abs((await p.locator('.timeline').evaluate((el) => el.scrollTop)) - 380) < 4)
  await click(p, '新对话')
  await click(p, '设置')
  await click(p.locator('dialog'), '新建本地 Bot')
  await p.locator('input[name=name]').fill('记录员')
  await p.locator('[name=role]').fill('整理记录')
  await click(p, '保存')
  await p.locator('nav').getByText('记录员').waitFor()
  for (const page of [p, m])
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  assert.deepEqual(errors, [])
  console.log(
    'Desktop, mobile, pairing, chat, meeting, task, persona, theme and cross-client sync passed',
    url,
  )
} catch (err) {
  console.log(errors)
  for (const ctx of browser.contexts())
    for (const p of ctx.pages()) await snap(p, 'failed-' + p.viewportSize().width)
  throw err
} finally {
  await browser.close()
  app.server.close()
  s.db.close()
  rmSync(folder, { recursive: true, force: true })
}
