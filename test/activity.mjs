import { chromium, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'
import { rememberLocal } from '../server/projects.mjs'
import { toolLog } from '../server/tools.mjs'

const root = mkdtempSync(join(tmpdir(), 'okh-steps-'))
const s = database(root)
const folder = join(root, '纸飞机')
mkdirSync(folder)
const project = await rememberLocal(s, folder)
const r = s.create({ topic: '多窗口草稿同步', kind: 'chat', members: ['codex'], project: project.id })
s.post(r, 'me', '请复查两个窗口同时保存时的表现。')
const m = s.post(r, 'codex', '已复现覆盖问题。两次保存读取了同一个版本号。')
r.origin = { source: 'codex', id: 'demo-thread', through: m.seq }
r.delivered = m.seq
s.save(r)
const agents = [
  {
    id: 'codex',
    name: 'Codex',
    models: [{ id: 'basic', label: 'GPT-6.3 Astra', efforts: [{ value: 'high' }], defaultEffort: 'high' }],
    model: 'basic',
  },
]
let reads = 0,
  release,
  asks = 0
const completion = new Promise((ok) => {
  release = ok
})
const app = web(s, resolve('dist'), {
  load: async () => ({ agents, projects: [], online: false, orcaDisabled: true }),
  historyList: async () => ({ items: [] }),
  readActivity: async (p, o, t) => {
    reads++
    assert.equal(o.id, r.origin.id)
    assert.equal(t.body, m.body)
    const saved = toolLog(Date.now, () => {})
    saved.codex(
      { type: 'commandExecution', id: 'first', command: 'git status --short', exitCode: 0, durationMs: 72 },
      true,
    )
    saved.codex({ type: 'agentMessage', phase: 'commentary', text: '先在两个窗口里保存同一份草稿。' }, true)
    saved.codex({ type: 'reasoning', text: 'must-hide' }, true)
    saved.codex({ type: 'contextCompaction', id: 'short' }, true)
    // A long import revealed from the end of the conversation should start at the first step.
    for (let i = 1; i <= 36; i++) saved.note('记录两边的草稿版本，第 ' + i + ' 次。')
    return saved.timeline(true)
  },
  ask: async (id, prompt, model, signal, delta, list, effort, opts) => {
    assert.doesNotMatch(prompt, /正在对照|git status|两个窗口里|npm run|检查了写入|must-hide/)
    if (asks++) return '已确认。'
    const log = opts.meter.tools
    log.codex(
      {
        type: 'agentMessage',
        phase: 'commentary',
        text: '我检查了写入顺序。两个窗口都读到了旧版本，正在对照保存前后的版本号。',
      },
      true,
    )
    let n = 0
    for (const [command, durationMs] of [
      ['git diff --stat', 28],
      ['rg -n version src/drafts.ts', 65],
      ['npm run test', 1520],
    ]) {
      const t = { id: 'run' + n++, type: 'commandExecution', command }
      log.codex(t, false)
      if (n === 3) await completion
      log.codex({ ...t, exitCode: 0, durationMs, aggregatedOutput: 'must-hide' }, true)
    }
    log.note('第一次保存完成后，第二个窗口能收到更新通知。接下来测试断网重连时，两份改动能否同时保留。')
    log.codex(
      { type: 'commandExecution', id: 'run4', command: 'npm run test:ui', exitCode: 0, durationMs: 3280 },
      true,
    )
    return '**两份草稿都保留了。** 重连时会先核对版本，有冲突时会让你选择要保留的内容。'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(6000)
await page.addInitScript((id) => {
  localStorage.theme = 'dark'
  localStorage.room = id
}, r.id)
const trace = page.locator('.history-activity')
const send = async (text) => {
  await page.locator('.box textarea').fill(text)
  await page.getByRole('button', { name: '发送', exact: true }).click()
}
const shot = async (name) => {
  if (!process.env.OKH_SHOTS) return
  mkdirSync(process.env.OKH_SHOTS, { recursive: true })
  await page.screenshot({ path: join(process.env.OKH_SHOTS, name + '.png') })
}
try {
  await page.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  await trace.getByText('查看过程').waitFor()
  assert.equal(reads, 0)
  await trace.locator('.trace-trigger').click()
  await trace.getByText('已压缩上下文').waitFor()
  const checkStart = async () => {
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))))
    assert(
      await trace.locator('.trace-trigger').evaluate((button) => {
        const root = button.closest('.timeline')
        const viewport = root.getBoundingClientRect()
        const first = button.closest('.history-activity').querySelector('summary').getBoundingClientRect()
        return (
          root.scrollHeight > root.clientHeight &&
          button.getBoundingClientRect().top >= viewport.top - 1 &&
          first.bottom <= viewport.bottom
        )
      }),
      'Opening a long history must keep the beginning on screen',
    )
  }
  await checkStart()
  await trace.locator('summary').click()
  await trace.getByText('git status --short').waitFor()
  assert.equal(reads, 1)
  await trace.locator('.trace-trigger').click()
  await trace.locator('.trace-trigger').click()
  await checkStart()
  await trace.locator('.trace-trigger').click()
  await send('修复之后，断网重连也能保留两份草稿吗？')
  await page.getByText('正在执行 3 条命令').waitFor()
  await page.getByText('正在执行 3 条命令').click()
  await page.locator('.tool-activity li').getByText('运行中').waitFor()
  await shot('activity-live')
  release()
  await page.getByText('两份草稿都保留了。').waitFor()
  await page.locator('.tool-activity[open] li').getByText('npm run test', { exact: true }).waitFor()
  assert.equal(await page.locator('.stage-note').count(), 2)
  assert.doesNotMatch(await page.locator('.timeline').innerText(), /must-hide/)
  assert.doesNotMatch(JSON.stringify(s.read(r.id)), /检查了写入|git diff/)
  assert.doesNotMatch(
    JSON.stringify(s.db.prepare('SELECT body FROM usage_events').all()),
    /检查了写入|git diff/,
  )
  await shot('activity')
  await page.reload()
  await page.getByText('执行了 3 条命令').click()
  await page.getByText('git diff --stat').waitFor()
  await page.setViewportSize({ width: 390, height: 815 })
  await page.getByText('git diff --stat').waitFor()
  assert(
    await page
      .locator('.stream,.tool-activity,.tool-activity li,body')
      .evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth + 1)),
  )
  await shot('activity-mobile')
  await send('请确认。')
  await page.getByText('已确认。', { exact: true }).waitFor()
  assert.equal(asks, 2)
  assert.equal(reads, 1)
  assert.deepEqual(errors, [])
  console.log('Local trace, lazy history, live transition, reload, phone and next-turn isolation passed')
} finally {
  release()
  await browser.close()
  await new Promise((ok) => app.server.close(ok))
  s.db.close()
  rmSync(root, { recursive: true, force: true })
}
