import { registerFixtures } from './fixtures.mjs'
import { chromium, webkit } from 'playwright'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'
const folder = mkdtempSync(join(tmpdir(), 'okh-controls-'))
const s = database(folder)
const models = ['GPT-6.3-Astra', 'GPT-6.2-Astra', 'GPT-6.2-Sol', 'GPT-6.1', 'GPT-6'].map((label, i) => ({
  id: 'model-' + i,
  label,
  defaultEffort: 'medium',
  efforts: ['low', 'medium', 'high', 'xhigh', 'persistent'].map((value) => ({ value })),
}))
const project = { name: '项目笔记', repo: 'studio', id: 'studio', main: true, path: folder, branch: 'main' }
registerFixtures(s,[project])
const agents = ['Codex', 'Antigravity', 'DeepSeek', 'WorkBuddy'].map((name, i) => ({
  id: ['codex', 'antigravity', 'dsh', 'workbuddy'][i],
  name,
  model: models[0].id,
  models,
  installed: true,
}))
const records = Array.from({ length: 24 }, (_, i) => ({
  title:
    [
      '整理发布前的验收记录',
      '对齐移动端交互',
      '复查离线同步',
      '梳理更新日志',
      '导出第一版交互原型',
      '本地索引方案',
    ][i] || '交互改进第 ' + (i + 1) + ' 期',
  id: 'record-' + i,
  source: 'codex',
  agent: 'codex',
  project: project.id,
  updated: Date.now() - i * 12000,
}))
const text =
  '已按优先级整理了两类验收场景。先确认本机记录能完整保存，再检查多端的增量同步。\n\n| 验收场景 | 操作与通过条件 |\n|---|---|\n| 离线编辑 | 断网时编辑两条草稿，重开后核对原文、附件和最后修改时间。 |\n| 跨端同步 | 重连后在另一台设备上打开项目，检查双方的内容与版本号。 |\n\n如果两个窗口同时修改同一条笔记，先保留双方版本，再让用户选择要保留的内容。'
const inputs = [],
  errors = []
const app = web(s, resolve('dist'), {
  load: async () => ({ agents, projects: [project] }),
  historyList: async (_p, cursor, archived) =>
    archived
      ? { items: [{ ...records[0], archived: true, id: 'archive-1', title: '旧版原型' }] }
      : cursor
        ? { items: records.slice(5) }
        : { items: records.slice(0, 5), cursor: 'next' },
  readHistory: async (_p, id) => ({
    title: records.find((t) => t.id === id).title,
    agent: 'codex',
    messages: [
      { author: 'me', body: '上次的草稿还在吗？' },
      { author: 'codex', body: '已保存在本机，可在当前项目中继续。' },
    ],
  }),
  ask: async (id, prompt, model, signal, delta, _list, effort, opts) => {
    inputs.push({ id, prompt, model, effort, scope: opts.sandbox, count: opts.images.length })
    opts.meter.report({
      window: 128000,
      used: 35968,
      input: 35629,
      output: 339,
      source: 'Codex',
      cached: 1024,
      reasoning: 89,
    })
    delta('正在整理')
    await new Promise((resolve) => setTimeout(resolve, 2630))
    return text
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const at = 'http://127.0.0.1:' + app.server.address().port + '/'
const shots = process.env.OKH_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const page = async (width, height, scale = 1) => {
  const p = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale })
  p.setDefaultTimeout(8500)
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(at + '#' + ticket(s))
  await p.locator('textarea').waitFor()
  return p
}
const btn = (p, name) => p.getByRole('button', { name, exact: true }).first()
const click = (p, name) => btn(p, name).click()
const snap = async (p, name) => {
  if (shots) {
    await p.screenshot({ path: join(shots, name + '.png') })
    if (name === 'conversation') await p.screenshot({ scale: 'css', path: join(shots, 'workspace.png') })
  }
}
const p = await page(1847, 1112, 2)
try {
  const stamp = await browser.newPage({ viewport: { width: 260, height: 160 } })
  await stamp.setContent(
    '<body style="display:grid;place-items:center;background:#e3eafc;font:600 30px -apple-system;color:#1e427b">Draft 07</body>',
  )
  const png = await stamp.screenshot()
  await stamp.close()
  const image = { name: 'UI.png', mimeType: 'image/png', buffer: png }
  const note = { name: '要求.md', mimeType: 'text/markdown', buffer: Buffer.from('验收时核对版本号') }
  await click(p, '项目笔记')
  await btn(p, records[10].title).waitFor()
  await click(p, '还有 12 条对话')
  await btn(p, records[23].title).waitFor()
  await click(p, '查看归档')
  await click(p, '还有 13 条对话')
  await btn(p, '旧版原型').waitFor()
  await click(p, '隐藏归档')
  await click(p, records[0].title)
  await p.locator('.message').last().waitFor()
  await p.locator('textarea').fill('请帮我列出发布之前最重要的验收场景。')
  await click(p, '选择模型与推理强度')
  await p.locator('.pick-list button').nth(1).click()
  await click(p, 'Persistent')
  await p.locator('.model-trigger').filter({ hasText: 'Persistent' }).waitFor()
  await click(p, '选择访问权限')
  await p.locator('.access-option').filter({ hasText: '完全访问' }).click()
  await click(p, '取消')
  assert.match(await p.locator('.access-trigger').innerText(), /只读/)
  await click(p, '选择访问权限')
  await p.locator('.access-option').filter({ hasText: '只读' }).click()
  const chooser = p.waitForEvent('filechooser')
  await click(p, '添加附件')
  await (await chooser).setFiles([note, image])
  await click(p, '移除 UI.png')
  await p.locator('textarea').evaluate((el, data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(data)], 'clipboard.png', { type: 'image/png' }))
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: dt })
    el.dispatchEvent(event)
  }, Array.from(png))
  await btn(p, '移除 clipboard.png').waitFor()
  await click(p, '发送')
  await p.locator('.table-scroll').waitFor()
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0].model, 'model-1')
  assert.equal(inputs[0].effort, 'persistent')
  assert.equal(inputs[0].count, 1)
  assert.equal(inputs[0].scope, 'read-only')
  assert.match(inputs[0].prompt, /核对版本号/)
  assert.match(inputs[0].prompt, /上次的草稿/)
  await p.getByText('28.1%', { exact: true }).waitFor()
  const mine = await p.locator('.mine .message-body').last().boundingBox()
  const theirs = await p.locator('.answer .message-body').last().boundingBox()
  assert(mine.x > theirs.x + 100 && Math.abs(mine.x + mine.width - theirs.x - theirs.width) < 3)
  await p.locator('.message .files img').waitFor()
  await click(p, '标记为上下文重点')
  await btn(p, '取消重点').waitFor({ state: 'attached' })
  await snap(p, 'conversation')
  await click(p, '选择模型与推理强度')
  await snap(p, 'model-menu')
  await click(p, '查看用量')
  await p.getByText('35,968 / 128,000 tok').waitFor()
  await snap(p, 'usage-menu')
  await p.getByLabel('上下文显示').selectOption('used')
  await p.keyboard.press('Escape')
  assert.match(await btn(p, '查看上下文和用量').innerText(), /36.0k tok/)
  await click(p, '选择访问权限')
  await snap(p, 'access-menu')
  await p.locator('.access-option').filter({ hasText: '完全访问' }).click()
  await click(p, '允许本轮完全访问')
  await p.locator('.box textarea').evaluate((el, data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(data)], '版本.png', { type: 'image/png' }))
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: dt })
    el.dispatchEvent(event)
  }, Array.from(png))
  await btn(p, '移除 版本.png').waitFor()
  await snap(p, 'draft')
  await click(p, '选择访问权限')
  await p.locator('.access-option').filter({ hasText: '只读' }).click()
  await p.setViewportSize({ width: 998, height: 823 })
  await p.locator('aside').waitFor({ state: 'hidden' })
  await p.waitForFunction(() => {
    const el = document.querySelector('.timeline')
    return el.scrollHeight - el.scrollTop - el.clientHeight < 3
  })
  await snap(p, 'compact')
  await p.getByLabel('消息', { exact: true }).fill('保存草稿')
  await click(p, '新对话')
  await click(p, records[0].title)
  await btn(p, '移除 版本.png').waitFor()
  assert.equal(await p.locator('textarea').inputValue(), '保存草稿')
  await click(p, '移除 版本.png')
  assert.match(await p.locator('.access-trigger').innerText(), /只读/)
  await click(p, '新对话')
  await p.getByRole('button', { name: /^选择项目，/ }).click()
  await p.getByRole('dialog', { name: '选择项目' }).getByText(project.name, { exact: true }).click()
  await click(p, '选择访问权限')
  await p.locator('.access-option').filter({ hasText: '只读' }).click()
  await p.getByLabel('消息', { exact: true }).fill('新项目会话保留权限')
  await click(p, '发送')
  await p.locator('.table-scroll').waitFor()
  await btn(p, '选择访问权限').waitFor()
  assert.match(await p.locator('.access-trigger').innerText(), /只读/)
  const mobile = await page(390, 844, 2)
  await click(mobile, '打开侧栏')
  await click(mobile, '项目笔记')
  await click(mobile, records[0].title)
  await mobile.locator('.table-scroll').waitFor()
  await mobile.locator('.message .files img').waitFor()
  await snap(mobile, 'chat-mobile')
  await click(mobile, '选择模型与推理强度')
  await mobile.locator('.pick-menu').waitFor()
  await snap(mobile, 'model-mobile')
  await mobile.keyboard.press('Escape')
  for (const screen of [p, mobile])
    assert(
      await screen.evaluate(() =>
        ['.timeline', '.tools', '.box', 'body'].every((v) => {
          const el = document.querySelector(v)
          return el.scrollWidth <= el.clientWidth + 1
        }),
      ),
    )
  assert.deepEqual(errors, [])
  console.log('Composer, reasoning, access, history, attachments, cross-client images and layout passed')
} catch (e) {
  console.log(errors)
  await snap(p, 'composer-error')
  throw e
} finally {
  await browser.close()
  app.server.close()
  s.db.close()
  rmSync(folder, { recursive: true, force: true })
}
