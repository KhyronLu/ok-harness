import { chromium, webkit } from 'playwright'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'okh-usage-')))
const root = join(folder, 'antigravity', 'plugin_data', 'agy-powertools')
mkdirSync(root, { recursive: true })
const write = (name, rows) => writeFileSync(join(root, name + '.json'), JSON.stringify(rows))
const history = join(folder, '.claude', 'projects', 'demo')
const session = 'a3b74235-abef-4714-98fd-2deac5383048'
mkdirSync(history, { recursive: true })
writeFileSync(
  join(history, session + '.jsonl'),
  JSON.stringify({
    type: 'assistant',
    sessionId: session,
    timestamp: new Date(Date.now() - 60000).toISOString(),
    requestId: 'anonymized',
    message: {
      id: 'msg',
      model: 'claude-sonnet',
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 2,
        cache_read_input_tokens: 4000,
        cache_creation_input_tokens: 998,
        output_tokens: 11,
      },
    },
  }),
)
const s = database(folder),
  now = Date.now(),
  hour = 3600000
const email = 'private@example.invalid'
const rows = []
let seed = 81
function random() {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
for (let i = 0; i < 640; i++) {
  const n = i % 19,
    t = Math.round(random() * 157),
    model = n < 14 ? 'Gemini 4 Neon (High)' : n < 17 ? 'Gemini 4 Carbon (Medium)' : 'Gemini Helium'
  rows.push({
    id: 'sample' + i,
    conversationId: 'case' + n,
    model,
    timestampMs: now - (t + 2) * hour - random() * 400000,
    inputTokens: Math.round(2500 + random() * 40000),
    cacheReadTokens: Math.round(9000 + random() * 215000),
    outputTokens: Math.round(95 + random() * 6700),
    tps: Math.round(random() * 345 + 140) / 2,
    ttftMs: Math.round(random() * 18000),
    retries: i % 151 === 0 ? 1 : 0,
    status: i === 58 ? 'error' : 'success',
    error: i === 58 ? 'Excluded private error' : '',
    projectPath: 'private-project',
  })
}
for (let i = 0; i < 12; i++)
  rows.unshift({
    id: 'long-' + i,
    conversationId: 'long',
    model: 'Gemini 4 Neon (High)',
    responseModel: 'gemini-4-neon',
    timestampMs: now - (13 - i) * 26830,
    stepIndex: 10 + i * 2,
    inputTokens: i === 9 ? 185000 : Math.round(3000 + random() * 7300),
    cacheReadTokens: i === 9 ? 0 : 125000 + i * 6700,
    outputTokens: Math.round(130 + random() * 4600),
    tps: Math.round(random() * 2700) / 10 + 75,
    ttftMs: Math.round(2300 + random() * 7800),
    status: 'success',
  })
write('usage-history-cache', rows)
write('account-timeline', [{ sinceMs: 0, email }])
write('quota-snapshots', {
  sample: {
    email,
    observedAt: now,
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: 'weekly', remainingPercent: 37.5, resetTimeMs: now + hour },
          { window: '5h', remainingPercent: 78, resetTimeMs: now + 3 * hour },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [{ window: 'weekly', remainingPercent: 100, resetTimeMs: null }],
      },
    ],
  },
})
const agents = [
  {
    name: 'Codex',
    id: 'codex',
    models: [{ id: 'test-model', label: 'Test Model' }],
    model: 'test-model',
    native: true,
  },
]
let noOrca = false
const seen = [],
  saved = []
const memory = {
  async close() {},
  async call(a) {
    assert.ok(!['append', 'create'].includes(a.action) || a.confirm)
    if (a.action === 'search')
      return {
        project: 'workspace',
        items: [{ id: 'guide', path: 'projects/review.md', title: '草稿合并与原文保护' }],
      }
    if (a.action === 'read')
      return {
        revision: 'demo',
        project: 'workspace',
        text: '保存前先核对版本号。\n\n冲突时保留两份，等待确认。',
      }
    saved.push(a.body)
    return { saved: true, path: 'projects/review.md' }
  },
}
const app = web(s, resolve('dist'), {
  load: async () => ({ agents, online: false, projects: [], orcaDisabled: noOrca }),
  memory,
  configureOrca: (off) => {
    noOrca = off
  },
  checkCode: async () => ({ state: 'ready', method: 'claude.ai', label: 'claude.ai' }),
  measurements: {
    root: folder,
    readClaudeLimits: async () => [
      { group: 'Claude Code', window: '5h', reset: now + 3000000, remaining: 67.5 },
    ],
    readLimits: async () => ({
      accountId: 'private-account',
      rateLimits: {
        limitName: 'Codex',
        primary: { usedPercent: 26, windowDurationMins: 300, resetsAt: Math.ceil((now + 2 * hour) / 1000) },
        secondary: {
          usedPercent: 42,
          windowDurationMins: 10080,
          resetsAt: Math.ceil((now + 64 * hour) / 1000),
        },
      },
    }),
  },
  ask: async (_id, _prompt, _model, _signal, _delta, _list, _effort, { meter }) => {
    seen.push([_id, _prompt, _model])
    meter.report({ source: 'Codex', input: 10000, output: 500, cached: 8000, used: 10500, window: 128000 })
    return 'Usage was recorded.'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const shots = process.env.OKH_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const p = await browser.newPage({ viewport: { width: 1380, height: 940 } })
p.setDefaultTimeout(7000)
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
const btn = (name) => p.getByRole('button', { name, exact: true }).first()
const click = (name) => btn(name).click()
const snap = async (name) => {
  await p.evaluate(() => document.fonts.ready)
  if (shots) await p.screenshot({ path: join(shots, name + '.png') })
}
const fits = async () =>
  assert(await p.locator('.uc-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
try {
  await p.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  const draft = p.locator('.box textarea').first()
  await click('设置')
  if (process.env.OKH_ORCA !== 'off') {
    await p.getByRole('checkbox', { name: /仅本机直连/ }).click()
    await p.getByText('Orca 已停用', { exact: true }).waitFor()
    assert.equal(s.get('disable-orca'), true)
    await p.getByRole('checkbox', { name: /仅本机直连/ }).click()
    await p.getByText('Orca 离线', { exact: true }).waitFor()
    assert.equal(s.get('disable-orca'), false)
  }
  await click('检测登录')
  await click('启用 Claude Code')
  await btn('停用 Claude Code').waitFor()
  assert.equal(s.get('claude-method'), 'claude.ai')
  await p.keyboard.press('Escape')
  await draft.fill('keep this draft')
  await click('插件')
  await btn('从侧栏移除 PowerTools').waitFor()
  await click('固定到侧栏 Basic Memory')
  await snap('plugins')
  await p.keyboard.press('Escape')
  await click('Basic Memory')
  await p.locator('.bm-search button').waitFor()
  await p.keyboard.press('Escape')
  await click('自动化')
  await p.getByText('还没有任务', { exact: true }).waitFor()
  await snap('automation')
  await click('新建项目检查')
  assert.equal(await p.getByLabel('保存后启用').isChecked(), false)
  await p.keyboard.press('Escape')
  assert.equal(s.list('routine:').length, 0)
  assert.equal(seen.length, 0)
  await click('PowerTools · 用量中心')
  await p.locator('.uc-cells').waitFor()
  await p.getByText('652', { exact: true }).waitFor()
  await p.locator('.uc-range').filter({ hasText: '重置' }).waitFor()
  assert.equal(await p.getByLabel('全部账号').inputValue(), 'A1')
  await fits()
  await snap('usage-overview')
  await click('请求事件')
  await p.locator('.uc-flag').waitFor()
  await fits()
  await snap('usage-requests')
  await p.locator('.uc-flag').first().click()
  await p.getByText(/缓存归零.*命中率/).waitFor()
  await p.getByLabel('全部缓存').selectOption('alerts')
  await p.getByText('共 1 条', { exact: true }).waitFor()
  assert.equal(await p.locator('.uc-entry').count(), 1)
  await click('错误事件')
  await p.getByText(/共 6 条/).waitFor()
  await click('额度')
  await p.getByText('74% 剩余', { exact: true }).waitFor()
  await p.getByText('67.5% 剩余', { exact: true }).waitFor()
  await p.getByText('37.5% 剩余', { exact: true }).waitFor()
  assert.equal(await p.getByText('未提供重置时间').count(), 1)
  await snap('usage-quota')
  await click('价格')
  await click('编辑')
  for (const k of ['输入', '缓存读取', '输出']) await p.getByLabel(k + '单价', { exact: true }).fill('2.5')
  await click('保存')
  await p.getByText('自定义', { exact: true }).waitFor()
  await click('还原')
  await p.getByText('自定义', { exact: true }).waitFor({ state: 'hidden' })
  await p.locator('.uc-tabs').getByRole('button', { name: '设置' }).click()
  await p.getByLabel('群聊与互评', { exact: true }).selectOption('8000')
  await click('保存历史设置')
  await p.getByText(/设置已保存/).waitFor()
  assert.equal(s.get('usage-settings').group, 8000)
  await click('概览')
  await p.locator('.uc-cells').waitFor()
  await p.getByLabel('时间范围').selectOption('week')
  await p.locator('.uc-range').filter({ hasText: '重置' }).waitFor()
  await p.locator('.uc-cells button.level5').first().click()
  await p.getByText(/起的时段/).waitFor()
  await click('清空筛选')
  await p.getByText('共 652 条', { exact: true }).waitFor()
  await click('下一页')
  await p.getByText('2 / 17', { exact: true }).waitFor()
  await p.setViewportSize({ width: 390, height: 810 })
  await fits()
  await click('概览')
  await p.locator('.uc-cells').waitFor()
  await fits()
  await snap('usage-mobile')
  await p.setViewportSize({ width: 1380, height: 940 })
  await p.keyboard.press('Escape')
  assert.equal(await draft.inputValue(), 'keep this draft')
  await draft.press('Enter')
  await p.getByText('Usage was recorded.').waitFor()
  await click('查看上下文和用量')
  await click('用量中心 · 请求、缓存与额度')
  await p.getByText('共 1 条', { exact: true }).waitFor()
  await p.locator('.uc-entry').getByText('80.0%').waitFor()
  await assert.doesNotReject(fits())
  await p.getByLabel('数据来源', { exact: true }).selectOption('claude')
  await p.locator('.uc-entry').getByText('claude-sonnet').waitFor()
  await p.locator('.uc-entry').first().click()
  await p
    .getByText(/其中缓存写入/)
    .getByText('998')
    .waitFor()
  await click('价格')
  await click('编辑')
  for (const label of ['输入', '缓存读取', '缓存写入', '输出'])
    await p.getByLabel(label + '单价', { exact: true }).fill('3')
  await click('保存')
  await p.getByText('自定义', { exact: true }).waitFor()
  await click('概览')
  await p.getByText('$0.0150', { exact: true }).first().waitFor()
  await p.keyboard.press('Escape')
  await click('选择模型与推理强度')
  await click('Claude Code 的模型')
  await btn('Claude Code · Claude Opus').waitFor()
  await click('Claude Code · Claude Default')
  await p.getByText('撤销切换', { exact: true }).waitFor()
  await click('本地记忆')
  await p.getByLabel('搜索本地记忆').fill('版本')
  await p.locator('.bm-search button').click()
  await p.locator('.bm-results button').first().click()
  await p.locator('.bm textarea').waitFor()
  assert.match(await p.locator('.bm textarea').inputValue(), /保留两份/)
  await snap('memory')
  await p.locator('.bm textarea').fill('先保留两个版本。')
  await click('添加到对话')
  await p.locator('.compose .file-chip').waitFor()
  await draft.fill('还有什么建议？')
  await click('发送')
  await p.locator('.answer').nth(1).waitFor()
  assert.equal(seen.at(-1)[0], 'claude-code')
  assert.equal(seen.at(-1)[2], 'default')
  assert.match(seen.at(-1)[1], /先保留两个版本/)
  assert.doesNotMatch(seen.at(-1)[1], /保留两份/)
  await p.locator('.answer').last().getByRole('button', { name: '保存到 Basic Memory' }).click()
  await p.locator('.bm-results button').last().click()
  await p.locator('.bm textarea').fill('合并须确认')
  await click('确认追加')
  await p.getByText('已保存并回读').waitFor()
  await click('完成')
  assert.deepEqual(saved, ['合并须确认'])
  await p.locator('nav').getByRole('button', { name: '新会议', exact: true }).click()
  await p.locator('dialog').getByLabel('Claude Code', { exact: true }).check()
  assert.ok(await p.getByLabel('自动连续讨论').isDisabled())
  await p.keyboard.press('Escape')
  await p.locator('nav').getByRole('button', { name: '新群聊', exact: true }).click()
  await p.getByRole('button', { name: '更多群聊选项', exact: true }).click()
  const group = p.locator('.group-form')
  await group.getByLabel('Claude Code', { exact: true }).check()
  await group.getByLabel('Claude Code 模型', { exact: true }).selectOption('sonnet')
  await group.getByLabel('Claude Code 推理强度', { exact: true }).selectOption('high')
  await group.locator('[name=question]').fill('如何处理离线编辑冲突？')
  await group.locator('[name=discuss]').check()
  await group.getByLabel('首轮汇总人').selectOption('claude-code')
  await snap('claude-group')
  const start = seen.length
  await click('创建群聊')
  await p.locator('.answer .speaker').nth(4).waitFor()
  assert.equal(seen.length - start, 5)
  assert.deepEqual(
    seen
      .slice(start)
      .filter((x) => x[0] === 'claude-code')
      .map((x) => x[2]),
    ['sonnet', 'sonnet', 'sonnet'],
  )
  await click('查看上下文和用量')
  await p.getByLabel('自动压缩阈值').waitFor()
  await p.keyboard.press('Escape')
  // A synthetic long transcript in this test's isolated DB. No model call.
  const prior = s.rooms().find((x) => x.kind === 'chat')
  const keep = prior.id
  prior.topic = '离线草稿如何合并'
  prior.usage = { ...prior.usage, tps: 87.2, wholeTps: 60, model: 'Claude Sonnet' }
  for (const [question, answer] of [
    [
      '先约定草稿的数据结构。',
      '每份草稿保留文档编号、编辑设备、基础版本和正文。只有服务端确认成功，才更新本地的基础版本。',
    ],
    [
      '如果设备断网了呢？',
      '每次编辑先落到本地。没有收到服务端确认时，页面显示“仅在本机保存”。重新联网后再比对版本。',
    ],
    [
      '什么情况下能直接同步？',
      '本地草稿的基础版本等于服务端最新版本时，可以提交。否则先读取差异，让用户决定要保留什么。',
    ],
    [
      '多个浏览器标签能相互通知吗？',
      '同一来源的窗口可以通过 BroadcastChannel 通知其他页面文档已变更。通知只携带编号和版本，接收方再读取正文。',
    ],
    ['会不会重复保存？', '给每次保存分配请求标识。重试时复用该标识，收到同一批修改时返回原来的版本号。'],
    [
      '收到通知就更新吗？',
      '没有未保存修改的窗口可以更新。正在输入的窗口先保留文本和光标，在编辑器上方提示有新版。',
    ],
    [
      '如果是在两台设备上操作呢？',
      '每台设备各自保存草稿。跨设备的更新以服务端版本为准，本地保存时间只帮助展示先后顺序。',
    ],
    [
      '能不能自动合并一部分？',
      '可以比较基础稿和两份修改稿。各改一段时直接合并，同一段被改动时保留两份内容。',
    ],
    [
      '图片附件怎么办？',
      '先保存附件引用与说明。如果文件还在上传，把新版本标记为待同步，等到附件可读后再提交。',
    ],
    [
      '界面上怎么呈现？',
      '按段落并排显示两版。标出修改过的句子，用户可以选择其中一版，也可以在预览中手动编辑。',
    ],
    [
      '如何避免覆盖原文？',
      '预览只改临时副本。用户确认时再次核对版本号。如果版本已经变化，保留预览，再显示最新差异。',
    ],
    [
      '用户能撤销吗？',
      '保留合并前的草稿和编辑记录。撤销时创建一个新版本，其他设备已经保存的内容仍然可以找回。',
    ],
    [
      '怎么验收离线编辑？',
      '用两个窗口打开同一份草稿。断开其中一个窗口的网络，分别修改标题和正文，联网后检查两次修改是否都在。',
    ],
    [
      '两个窗口都改了标题，怎么处理？',
      '**让用户选定最终标题。** 正文没有冲突的部分仍然可以合并。\n\n- 列出两个标题和各自的修改时间。\n- 预览合并结果，确认后再保存。\n- 如需撤销，可以从历史中找回两版草稿。',
    ],
  ]) {
    s.post(prior, 'me', question)
    s.post(prior, prior.members[0], answer)
  }
  prior.delivered = s.recent(keep, 1)[0].seq
  s.save(prior)
  await p.evaluate((room) => {
    localStorage.room = room
  }, keep)
  await p.reload()
  await p.locator('.message').nth(29).waitFor()
  await draft.fill('保留哪几条修改记录？')
  await click('查看上下文和用量')
  const budget = p.getByLabel('自动压缩阈值')
  await budget.selectOption('4000')
  await p.waitForFunction(() => document.querySelector('#context-budget')?.value === '4000')
  await btn('压缩会话').waitFor()
  const inPanel = p.locator('.ctx')
  await inPanel.getByText(/预计 .*→/).waitFor()
  await snap('context')
  const before = s.read(keep)
  const bill = seen.length
  await click('压缩会话')
  await btn('撤销压缩').waitFor()
  assert(s.room(keep).compaction)
  assert.equal(s.room(keep).contextLimit, 4000)
  assert.equal(await draft.inputValue(), '保留哪几条修改记录？')
  await inPanel.locator('.ctx-largest summary').click()
  await inPanel.locator('.ctx-largest button').first().waitFor()
  await inPanel.locator('.ctx-largest summary').click()
  await p.setViewportSize({ width: 390, height: 800 })
  const box = await inPanel.boundingBox()
  assert(box.x >= 0 && box.x + box.width <= 390)
  await snap('context-mobile')
  await click('撤销压缩')
  await btn('压缩会话').waitFor()
  assert.equal(s.room(keep).compaction, undefined)
  assert.deepEqual(s.read(keep), before)
  assert.equal(seen.length, bill)
  await p.keyboard.press('Escape')
  await p.setViewportSize({ width: 1380, height: 940 })
  await click('设置')
  await click('停用 Claude Code')
  await p.locator('.code-connection').getByText('未启用', { exact: true }).waitFor()
  assert.equal(s.get('claude-method'), null)
  await p.keyboard.press('Escape')
  assert.deepEqual(errors, [])
  console.log('Usage center passed, filters, cache alert, cost, quota, drafts, local room, mobile')
} catch (e) {
  await snap('usage-failure')
  console.error(
    errors,
    (
      await p
        .locator('.usage-center')
        .innerText({ timeout: 500 })
        .catch(() => '')
    ).slice(0, 380),
  )
  throw e
} finally {
  await browser.close()
  app.server.closeAllConnections()
  await new Promise((resolve) => app.server.close(resolve))
  s.db.close()
  rmSync(folder, { recursive: true, force: true })
}
