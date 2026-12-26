import { chromium, webkit } from 'playwright'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { database, hash, uid } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'
import { geminiDesktop } from '../server/gemini.mjs'
import { rememberLocal, importHistory } from '../server/projects.mjs'

const dir = mkdtempSync(join(tmpdir(), 'okh-follow-'))
const s = database(dir)
const folder = join(dir, '纸飞机')
mkdirSync(folder)
const project = await rememberLocal(s, folder)
const agents = ['codex', 'antigravity', 'dsh', 'workbuddy', 'claude-code'].map((id, i) => ({
  id,
  name: ['Codex', 'Antigravity', 'DeepSeek', 'WorkBuddy', 'Claude Code'][i],
  model: 'standard',
  models: [
    {
      id: 'standard',
      label: ['GPT-6.3 Astra', 'Gemini Neon', 'DeepSeek V4', 'HY Flash', 'Sonnet'][i],
      defaultEffort: 'high',
      efforts: [{ value: 'medium' }, { value: 'high' }],
      ...(id === 'codex' && {
        windowEfforts: [{ value: 'low', unverified: true }, { value: 'medium' }, { value: 'high' }],
      }),
    },
  ],
}))
const messages = [{ author: 'me', body: '帮我检查离线保存，尤其是两扇窗口同时编辑的情况。' }]
const turn = { agent: 'codex', model: 'standard', effort: 'high', title: '离线草稿同步', messages, native: { title: '离线草稿同步' } }
const { id } = await importHistory(s, project, 'codex', 'example-codex', async () => turn)
const alt = {
  agent: 'antigravity',
  native: { app: 'antigravity', uuid: uid() },
  title: '重连后的冲突提示',
  messages: [{ author: 'me', body: '检查重连时的提示。' }],
}
await importHistory(s, project, 'antigravity', hash('agy:antigravity:' + alt.native.uuid), async () => alt)
let release
const gate = new Promise((resolve) => { release = resolve })
const fail = (windowCode, message) => { throw Object.assign(Error(message), { status: 409, windowCode }) }
const checks = []
const note = (index, text) => ({ index, type: 'note', text })
const steps = [
  note(1, '我先用两扇窗口打开同一份草稿，断网后分别编辑，再按相反顺序恢复连接。'),
  {
    index: 2,
    type: 'tool',
    kind: 'execute',
    label: 'git status --short',
    state: 'completed',
    durationMs: 45,
  },
  { index: 3, type: 'tool', kind: 'execute', label: 'npm test', state: 'running' },
]
let reads = 0
const errors = [],
  deliveries = [],
  local = []
let localPhase = false
const geminiCalls = []
const sidecarCalls = [], agyWindowSends = []
const app = web(s, resolve('dist'), {
  gemini: geminiDesktop(s, async (req) => {
    if (req.action === 'availability') return { state: 'running' }
    geminiCalls.push(req)
    if (req.action === 'models') return { model: req.choice ? 'Neon' : '自动', options: ['自动、根据需求调整回答', '更深入的分析、Neon'] }
    return req.action === 'inspect'
      ? { title: '草稿保存测试', anchor: 'a'.repeat(64), temporary: true }
      : { answer: 'Gemini 已收到草稿。', anchor: 'b'.repeat(64) }
  }),
  load: async () => ({ projects: [], agents }),
  historyList: async () => ({ items: [] }),
  readSnapshot: async (p, origin) => {
    assert.equal(p.id, project.id)
    if (origin.source === 'antigravity')
      return { ...alt, activity: { steps: [note(1, '正在检查冲突提示的文案。')] } }
    reads++
    return { ...turn, activity: { steps } }
  },
  readActivity: async () => ({ steps: [] }),
  readHistory: async () => turn,
  continuation: {
    sidecar: {
      async send(db, uuid, text) {
        assert.equal(db, s)
        sidecarCalls.push({ uuid, text })
        if (sidecarCalls.length === 1) throw Object.assign(Error('测试 Sidecar 未连接'), { status: 409 })
        alt.messages.push({ author: 'me', body: text })
      },
    },
    control: async ({ command, choice, agent, title, text }) => {
      if (command === 'inspectWindow') {
        assert.equal(text, undefined)
        assert.equal(choice, undefined)
        checks.push(agent)
        return 'ready'
      }
      if (agent === 'antigravity') {
        agyWindowSends.push(text)
        assert.equal(command, 'send')
        assert.equal(text, '保留未发送的内容')
        fail('draft', '原窗口还有草稿')
      }
      assert.equal(agent, 'codex')
      assert.equal(title, turn.title)
      if (command === 'applyModel') {
        assert.deepEqual(choice, { model:'standard', effort:'medium' })
        assert.equal(text, '')
        return 'ready'
      }
      if (text === '原窗口有草稿') fail('draft', '原窗口已有草稿')
      if (text === '会话不匹配') {
        await gate
        fail('wrong', '未匹配到目标对话')
      }
      if (text === '未授权') fail('access', '缺少辅助功能权限')
      deliveries.push(text)
      messages.push({ author: 'me', body: text }, { author: 'codex', body: '原窗口确认了第二版。' })
      return 'sent'
    },
  },
  ask: async (id, prompt) => {
    local.push({ id, prompt })
    return '单独保留两份修改。'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 880 } })
page.on('pageerror', (e) => errors.push(e.message))
page.on('request', (r) => {
  if (r.url().endsWith('/api/syncHistory') || (!localPhase && r.url().endsWith('/api/post')))
    errors.push('unexpected API call')
})
page.setDefaultTimeout(9000)
await page.addInitScript((id) => {
  localStorage.room ||= id
  localStorage.theme = 'dark'
}, id)
const shot = async (name, locator = page) => {
  if (!process.env.OKH_SHOTS) return
  mkdirSync(process.env.OKH_SHOTS, { recursive: true })
  await locator.screenshot({ path: join(process.env.OKH_SHOTS, name + '.png') })
}
try {
  await page.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  const output = page.locator('.timeline')
  const pause = page.getByRole('button', { name: '暂停自动同步' })
  await output.getByText('npm test', { exact: true }).waitFor()
  await output.locator('summary').click()
  await output.getByText('运行中').waitFor()
  await page.locator('.box textarea').fill('保留这份草稿')
  steps[2].state = 'completed'
  steps.push(note(4, '两次编辑都读到了旧版本。现在用版本号核对写入顺序，再验证重连时能否保留两份草稿。'), {
    index: 5,
    type: 'tool',
    kind: 'execute',
    state: 'running',
    label: 'node --test test/sync.mjs',
  })
  await output.getByText('node --test test/sync.mjs').waitFor()
  assert.equal(await output.locator('details[open]').count(), 1)
  await shot('follow-live')
  await pause.click()
  const frozen = reads
  steps[4].state = 'completed'
  messages.push({ author: 'codex', body: '两份草稿均已保留。' })
  const menu = page.locator('.pick-menu.unified')
  await page.locator('.model-trigger').click()
  await menu.locator('.agent-rail img').nth(4).waitFor()
  const imgs = menu.locator('.agent-rail img')
  assert.equal(await imgs.count(), 5)
  assert(
    await imgs.evaluateAll((list) =>
      list.every((i) => i.complete && i.naturalWidth && i.src.startsWith('data:image/svg+xml')),
    ),
  )
  await shot('follow-icons', menu)
  await menu.getByRole('button', { name: 'DeepSeek 的模型' }).click()
  await menu.getByText('DeepSeek V4').waitFor()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1700)
  assert.equal(reads, frozen)
  assert.equal(await output.getByText('两份草稿均已保留。').count(), 0)
  await page.getByRole('button', { name: '恢复自动同步' }).click()
  await output.getByText('两份草稿均已保留。').waitFor()
  assert.equal(await output.locator('.stage-note').count(), 2)
  await output.locator('details[open] li').getByText('npm test', { exact: true }).waitFor()
  assert.equal(await page.locator('.box textarea').inputValue(), '保留这份草稿')
  assert.equal(s.read(id).length, 2)
  await page.getByRole('button', { name: alt.title, exact: true }).click()
  await output.getByText('正在检查冲突提示的文案。').waitFor()
  assert.equal(await output.getByText('两份草稿均已保留。').count(), 0)
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.locator('.model-trigger').click()
  await imgs.nth(4).waitFor()
  await shot('follow-light', menu)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 820 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot('follow-mobile')
  const before = reads
  alt.messages.push({ author: 'antigravity', body: '重连提示检查完毕。' })
  await output.getByText('重连提示检查完毕。').waitFor()
  assert.equal(reads, before)
  assert.equal(await output.locator('.stage-note').count(), 1)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const draft = page.locator('.box textarea')
  await page.setViewportSize({ width: 1440, height: 900 })
  const start = await page.evaluate(() => performance.timeOrigin)
  const status = page.locator('small[role=status]')
  await draft.fill('保留未发送的内容')
  await draft.press('Enter')
  await status.filter({ hasText: '原窗口还有草稿' }).waitFor()
  if (process.platform === 'darwin') {
    await click('检查原窗口')
    await status.filter({ hasText: '已匹配原窗口' }).waitFor()
  }
  assert.equal(await draft.inputValue(), '保留未发送的内容')
  await click('Sidecar')
  await button('设置 Sidecar').waitFor()
  assert.equal(await button('Sidecar').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('检查原窗口').count(), 0)
  assert.equal(await page.locator('.model-trigger, .box input[type=file]').count(), 0)
  await page.setViewportSize({ width: 390, height: 820 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot('follow-sidecar-mobile')
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.equal(await draft.inputValue(), '保留未发送的内容')
  const submitting = page.waitForRequest((req) => req.url().endsWith('/api/original'))
  await draft.press('Enter')
  assert.equal((await submitting).postDataJSON().channel, 'sidecar')
  await status.filter({ hasText: '测试 Sidecar 未连接' }).waitFor()
  assert.equal(await draft.inputValue(), '保留未发送的内容')
  assert.deepEqual(sidecarCalls, [{ uuid: alt.native.uuid, text: '保留未发送的内容' }])
  await draft.fill('通过 Sidecar 继续')
  await draft.press('Enter')
  await output.getByText('通过 Sidecar 继续').waitFor()
  await status.filter({ hasText: '原会话正在回复' }).waitFor()
  await draft.fill('等待期间的新草稿')
  assert(await page.locator('.box .send').isDisabled())
  assert.equal(await button('停止原任务').count(), 0)
  await draft.press('Enter')
  alt.messages.push({ author: 'antigravity', body: '已通过 Sidecar 收到。' })
  await output.getByText('已通过 Sidecar 收到。').waitFor()
  await page.locator('.box .send:enabled').waitFor()
  assert.equal(sidecarCalls.length, 2)
  assert.deepEqual(sidecarCalls[1], { uuid: alt.native.uuid, text: '通过 Sidecar 继续' })
  assert.deepEqual(agyWindowSends, ['保留未发送的内容'])
  await click('原窗口')
  await page.locator('.model-trigger').waitFor()
  assert.equal(await draft.inputValue(), '等待期间的新草稿')
  assert.equal(await button('原窗口').getAttribute('aria-pressed'), 'true')
  await click(turn.title)
  await output.getByText('两份草稿均已保留。').waitFor()
  assert.equal(await button('原会话').getAttribute('aria-pressed'), 'true')
  await draft.fill('会话不匹配')
  await draft.press('Enter')
  // Let a real poll observe the busy state before the native call fails.
  await status.filter({ hasText: '正在提交原会话' }).waitFor()
  release()
  await status.filter({ hasText: '未匹配到目标对话' }).waitFor()
  await page.locator('.continuation-options button:enabled').first().waitFor()
  assert.equal(await draft.inputValue(), '会话不匹配')
  await draft.fill('未授权')
  await draft.press('Enter')
  await status.filter({ hasText: '缺少辅助功能权限' }).waitFor()
  if (process.platform === 'darwin') {
    await button('打开辅助功能设置').waitFor()
    await click('检查原窗口')
    await status.filter({ hasText: '已匹配原窗口' }).waitFor()
    assert.deepEqual(checks, ['antigravity', 'codex'])
  } else assert.equal(await button('检查原窗口').count(), 0)
  assert.equal(await draft.inputValue(), '未授权')
  assert.equal(await page.evaluate(() => performance.timeOrigin), start)
  assert.deepEqual(deliveries, [])
  await draft.fill('原窗口有草稿')
  await draft.press('Enter')
  await page.getByText('原窗口已有草稿').waitFor()
  assert.equal(await draft.inputValue(), '原窗口有草稿')
  assert.equal(s.read(id).length, 2)
  await draft.fill('请确认第二版是否也能保留。')
  await draft.press('Enter')
  await output.getByText('原窗口确认了第二版。').waitFor()
  assert.equal(await output.getByText('请确认第二版是否也能保留。').count(), 1)
  assert.equal(s.read(id).length, 4)
  assert.deepEqual(deliveries, ['请确认第二版是否也能保留。'])
  assert.equal(local.length, 0)
  await shot('original')
  await draft.fill('仅在这里讨论这个方案')
  const trigger = page.locator('.model-trigger')
  assert.match(await trigger.innerText(), /GPT-6.3 Astra/)
  await trigger.click()
  await click('Codex · GPT-6.3 Astra')
  await menu.getByRole('button', { name: /Low.*需原窗口确认/ }).click()
  await button('跟随原端模型').waitFor()
  assert.deepEqual(s.room(id).nativeChoice, { model: 'standard', effort: 'low' })
  assert.equal(await button('原会话').getAttribute('aria-pressed'), 'true')
  await trigger.click()
  await click('Codex · GPT-6.3 Astra')
  await click('Medium')
  await button('跟随原端模型').waitFor()
  assert.deepEqual(s.room(id).nativeChoice, { model: 'standard', effort: 'medium' })
  assert.equal(await button('原会话').getAttribute('aria-pressed'), 'true')
  await trigger.getByText('Medium', { exact: true }).waitFor()
  assert.equal(await button('使用此模型独立续写').count(), 0)
  assert.equal(await draft.inputValue(), '仅在这里讨论这个方案')
  await click('应用到原窗口')
  await page.getByText('原窗口已确认模型与推理强度', { exact: true }).waitFor()
  assert.equal(await draft.inputValue(), '仅在这里讨论这个方案')
  await click('跟随原端模型')
  await button('跟随原端模型').waitFor({ state: 'hidden' })
  assert.match(await trigger.innerText(), /High/)
  async function handoff() {
    await click('选择模型与推理强度')
    await click('Antigravity 的模型')
    await click('Antigravity · Gemini Neon')
    await click('High')
    await button('撤销切换').waitFor()
  }
  await handoff()
  await click('撤销切换')
  await button('原会话').waitFor()
  assert.equal(await button('原会话').getAttribute('aria-pressed'), 'true')
  await handoff()
  assert.equal(await draft.inputValue(), '仅在这里讨论这个方案')
  localPhase = true
  await draft.press('Enter')
  await output.getByText('单独保留两份修改。').waitFor()
  assert.equal(local[0].id, 'antigravity')
  assert.match(local[0].prompt, /原窗口确认了第二版/)
  assert.equal(s.room(id).origin.detached, true)
  await click('打开原会话')
  await button('原会话').waitFor()
  assert.equal(await output.getByText('单独保留两份修改。').count(), 0)
  const original = s.rooms().find((r) => r.id !== id && r.origin?.id === 'example-codex')
  assert.equal(s.read(original.id).length, 4)
  await click('选择模型与推理强度')
  await click('从此对话建群聊')
  await page.locator('.group-form textarea').fill('请各自评估两种处理办法。')
  await click('创建群聊')
  await output.getByText('单独保留两份修改。').first().waitFor()
  assert(s.rooms().some((r) => r.group && r.contextSource?.id === original.id))
  assert.equal(s.read(original.id).length, 4)
  assert.equal(deliveries.length, 1)
  await page.evaluate((id) => {
    localStorage.room = id
  }, original.id)
  await page.reload()
  await click('独立续写')
  await page.locator('.access-trigger').waitFor()
  await page.reload()
  await page.locator('.access-trigger').waitFor()
  assert.equal(await button('独立续写').getAttribute('aria-pressed'), 'true')
  await draft.fill('同一成员也能单独续写')
  await draft.press('Enter')
  await output.getByText('单独保留两份修改。').waitFor()
  assert.equal(local.at(-1).id, 'codex')
  assert(s.room(original.id).origin.detached)
  assert.equal(deliveries.length, 1)
  assert.equal(messages.length, 4)
  await click('打开原会话')
  await button('原会话').waitFor()
  const current = s.rooms().find((r) => r.origin?.id === 'example-codex' && !r.origin.detached)
  await draft.fill('冲突前的本地草稿')
  messages[3] = { author: 'codex', body: '原端更新了上一条回答。' }
  await page.getByText('保留副本并重新同步', { exact: true }).click()
  await output.getByText('原端更新了上一条回答。').waitFor()
  assert(s.room(current.id).origin.detached)
  assert.equal(s.read(current.id).at(-1).body, '原窗口确认了第二版。')
  assert.equal(deliveries.length, 1)
  await click('连接 Gemini')
  await click('检测当前对话')
  await page.getByText('草稿保存测试', { exact: true }).waitFor()
  await page.getByText(/临时对话。连接后收发的消息会保存在本机/).waitFor()
  await click('连接此对话')
  await page.locator('.origin').filter({ hasText: '草稿保存测试' }).waitFor()
  assert.equal(await page.locator('.box input[type=file]').count(), 0)
  await click('选择 Gemini 模型')
  await click('更深入的分析、Neon')
  await page.getByText('Gemini · Neon', { exact: true }).waitFor()
  await draft.fill('请核对草稿')
  await draft.press('Enter')
  await output.getByText('Gemini 已收到草稿。').waitFor()
  assert.deepEqual(geminiCalls.map((c) => c.action), ['inspect', 'inspect', 'models', 'models', 'send'])
  assert.equal(geminiCalls.at(-1).model, 'Neon')
  assert.equal(geminiCalls.at(-1).text, '请核对草稿')
  assert.equal(geminiCalls.at(-1).temporary, true)
  assert.deepEqual(errors, [])
  console.log(
    'Live activity, pause, deduplication, five offline model icons, original sends, handoff and isolated groups passed',
  )
} catch (e) {
  await shot('failure')
  throw e
} finally {
  await browser.close()
  await new Promise((ok) => app.server.close(ok))
  s.db.close()
  rmSync(dir, { recursive: true, force: true })
}
