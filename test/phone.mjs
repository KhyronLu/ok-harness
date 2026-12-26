import { chromium, webkit } from 'playwright'
import { mkdtempSync, realpathSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { database, hash, uid } from '../server/store.mjs'
import { web, ticket as localTicket } from '../server/web.mjs'
import { rememberLocal, importHistory } from '../server/projects.mjs'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-test-')))
const s = database(join(root, 'state')),
  p = await rememberLocal(s, root)
const body = '请复查一下草稿保存和断网重连的逻辑。'
const note = '我先检查离线草稿，接着模拟两台设备同时保存。'
const turn = {
  agent: 'codex',
  title: '离线草稿同步',
  messages: [{ author: 'me', body }],
  native: { title: '离线草稿同步', turn: 'demo' },
  activity: {
    steps: [
      { index: 1, type: 'note', text: note },
      { index: 2, type: 'tool', kind: 'execute', state: 'completed', label: 'git status --short' },
      { index: 3, type: 'tool', kind: 'execute', state: 'running', label: 'npm test' },
    ],
  },
}
const { id } = await importHistory(s, p, 'codex', 'thread-12345678', async () => turn)
const uuid = uid()
const windowTurn = {
  agent: 'antigravity',
  title: '窗口补充',
  native: { app: 'antigravity', uuid },
  messages: [{ author: 'me', body: '检查授权' }],
}
await importHistory(s, p, 'antigravity', hash('agy:antigravity:' + uuid), async () => windowTurn)
const direct = s.create({
  topic: '重连提醒',
  members: ['antigravity'],
  kind: 'chat',
  project: p.id,
  models: { antigravity: 'demo' },
})
let simulatedOffline = false, owned = false
const calls = [],
  errors = []
const app = web(s, resolve('dist'), {
  load: async () => ({
    agents: ['codex', 'antigravity'].map((id) => ({
      id,
      name: id === 'codex' ? 'Codex' : 'Antigravity',
      model: 'demo',
      models: [{ id: 'demo', label: 'Demo' }],
    })),
    projects: [],
  }),
  historyList: async () => ({ items: [] }),
  readActivity: async () => ({ steps: [] }),
  readSnapshot: async (_, origin) => structuredClone(origin.source === 'codex' ? turn : windowTurn),
  shared: {
    owns: () => owned,
    canInterrupt: (id, turnId, cwd) => owned && id === 'thread-12345678' && turnId === 'demo' && cwd === p.path,
    submit: async (input) => {
      calls.push(input)
      return { outcome: 'sent' }
    },
  },
  ask: async (id, text, model, signal, partial) => {
    calls.push(id)
    partial('正在验证重连提示。')
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('stop'))))
  },
  mobile: {
    port: 0,
    interfaces: () => [{ address: '127.0.0.1', mask: '255.255.255.255', name: '本机演示' }],
    control: async (input) => {
      calls.push(input)
      if (input.command === 'send') return 'queued'
      if (input.command === 'stop') return 'stopped'
      return 'running'
    },
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const browser = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const desktop = await browser.newPage({ viewport: { width: 1280, height: 850 } })
const mobile = await browser.newPage({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  ignoreHTTPSErrors: true,
  colorScheme: 'dark',
})
const shot = async (page, label) => {
  if (!process.env.OKH_SHOTS) return
  mkdirSync(process.env.OKH_SHOTS, { recursive: true })
  await page.screenshot({ path: join(process.env.OKH_SHOTS, label + '.png') })
}
for (const page of [desktop, mobile]) {
  page.setDefaultTimeout(10500)
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('console', (m) => {
    if (
      simulatedOffline &&
      page === mobile &&
      m.text() === 'Failed to load resource: WebKit encountered an internal error'
    )
      return
    if (
      ['error', 'warning'].includes(m.type()) &&
      !/status of 40[13]|ERR_INTERNET_DISCONNECTED|network connection was lost|Internet connection appears to be offline|offline|Failed to fetch/i.test(
        m.text(),
      )
    )
      errors.push(m.text().slice(0, 120))
  })
  await page.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
  )
}
const btn = (name, page = desktop) => page.getByRole('button', { name, exact: true })
const text = (t, page = mobile) => page.getByText(t, { exact: true })
try {
  await desktop.addInitScript((id) => {
    localStorage.room = id
    localStorage.theme = 'dark'
  }, id)
  await desktop.goto('http://127.0.0.1:' + app.server.address().port + '/#' + localTicket(s))
  await btn('手机连接').click()
  await btn('开启手机连接').click()
  await desktop.getByRole('checkbox', { name: /允许手机在空闲时发言/ }).check()
  assert.equal(await btn('辅助功能授权').count(), 0)
  await btn('生成配对二维码').click()
  const svg = desktop.locator('.phone-confirm svg').first()
  await svg.waitFor()
  // Decode the rendered QR locally. No QR images are persisted in the repo.
  const path = join(root, 'qr.png')
  await svg.screenshot({ path })
  const link = execFileSync(
    '/usr/bin/swift',
    [
      '-e',
      String.raw`import AppKit
 import CoreImage
 let image=CIImage(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]))!
 let detector=CIDetector(ofType:CIDetectorTypeQRCode,context:nil,options:[CIDetectorAccuracy:CIDetectorAccuracyHigh])!
 print((detector.features(in:image).first as? CIQRCodeFeature)?.messageString ?? "")`,
      path,
    ],
    { encoding: 'utf8' },
  ).trim()
  assert.ok(/^https:\/\/127\.0\.0\.1:\d+\/phone\/#[\w-]{43}$/.test(link))
  await mobile.goto(link)
  await mobile.locator('.ph-pair strong').waitFor()
  assert.equal(await mobile.title(), 'OK Harness')
  assert(!mobile.url().includes('#'))
  assert.equal(
    await desktop.locator('.phone-confirm strong').innerText(),
    await mobile.locator('.ph-pair strong').innerText(),
  )
  await shot(desktop, 'desktop')
  await btn('一致，允许配对').click()
  await text(note).waitFor()
  await mobile.locator('.tool-activity summary').click()
  await text('git status --short').waitFor()
  await shot(mobile, 'progress')
  await mobile.setViewportSize({ width: 320, height: 630 })
  assert(
    await mobile.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.querySelector('.ph-stream').scrollWidth <= innerWidth,
    ),
  )
  await mobile.setViewportSize({ width: 390, height: 844 })
  assert(
    await mobile.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.querySelector('.ph-stream').scrollWidth <= innerWidth,
    ),
  )
  simulatedOffline = true
  await mobile.context().setOffline(true)
  await mobile.getByText(/连接中断/).waitFor()
  simulatedOffline = false
  await mobile.context().setOffline(false)
  await mobile.getByText(/连接中断/).waitFor({ state: 'hidden' })
  await mobile.locator('textarea').fill('也请检查两边的数据是否一致。')
  await text('本轮回复结束后可发送').waitFor()
  assert(await btn('发送', mobile).isDisabled())
  assert.equal(await btn('补充指令', mobile).count(), 0)
  assert.equal(await btn('停止任务', mobile).count(), 0)
  owned = true
  await btn('停止任务', mobile).click()
  await btn('确认停止', mobile).waitFor()
  owned = false
  await btn('确认停止', mobile).waitFor({ state: 'hidden' })
  assert.equal(await btn('停止任务', mobile).count(), 0)
  assert.equal(calls.length, 0)
  turn.activity.steps[2].state = 'completed'
  turn.messages.push({ author: 'codex', body: '两台设备的草稿都已保留。' })
  await text('Codex 已完成回复').waitFor()
  await text('两台设备的草稿都已保留。', desktop).waitFor()
  await shot(mobile, 'done')
  assert.equal(await mobile.locator('textarea').inputValue(), '也请检查两边的数据是否一致。')
  await btn('发送', mobile).click()
  await text('已发送，正在同步').waitFor()
  assert.equal(calls[0].text, '也请检查两边的数据是否一致。')
  assert.equal(calls[0].phone, true)
  assert.equal(s.read(id).length, 2)
  const share = async (name) => {
    await desktop.locator('dialog').getByTitle('关闭').click()
    await desktop.getByRole('button', { name, exact: true }).click()
    await btn('手机连接').click()
    await desktop.getByRole('checkbox', { name: /允许手机/ }).check()
    await btn('添加当前对话').click()
    await btn('已配对对话', mobile).click()
    await mobile.getByText(name).click()
  }
  await share('窗口补充')
  await btn('辅助功能授权').waitFor()
  await mobile.locator('textarea').fill('检查窗口操作')
  await btn('补充指令', mobile).click()
  await text('已排入原对话').waitFor()
  assert.equal(calls[1].agent, 'antigravity')
  await share('重连提醒')
  // Lose the acknowledgement after the server accepts the message. The
  // next poll sees an active turn, but retry must reuse the first receipt.
  await mobile.evaluate(() => {
    const request = window.fetch
    window.fetch = async (...args) => {
      const result = await request(...args)
      if (args[0] === '/phone/api/send' && result.ok) {
        window.fetch = request
        throw new TypeError('response lost')
      }
      return result
    }
  })
  await mobile.locator('textarea').fill('检查重连')
  await btn('发送', mobile).click()
  await text('正在验证重连提示。').waitFor()
  await mobile.getByText(/未收到确认/).waitFor()
  await btn('补充指令', mobile).click()
  await text('已发送，正在同步').waitFor()
  assert.equal(s.room(direct.id).queue.length, 0)
  assert.equal(s.read(direct.id).length, 1)
  assert.equal(s.read(direct.id).at(-1).body, '检查重连')
  await btn('停止任务', mobile).click()
  await btn('确认停止', mobile).click()
  await text('已停止本轮任务').waitFor()
  assert(!s.room(direct.id).active)
  await btn('撤销').click()
  await text('连接你的 Mac').waitFor()
  assert.equal(await mobile.getByText('检查重连').count(), 0)
  for (const page of [desktop, mobile]) assert.equal(await page.locator('vite-error-overlay').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    'QR decode, matching approval, scoped rooms, live progress, offline reconnect, steering, completion, direct send/stop and revocation passed',
  )
} catch (err) {
  await shot(mobile, 'trouble-mobile')
  await shot(desktop, 'trouble-mac')
  console.log(
    errors,
    (await mobile.locator('body').innerText()).slice(-320),
    (await desktop.locator('dialog').allInnerTexts()).join('').slice(-340),
  )
  throw err
} finally {
  await browser.close()
  await new Promise((ok) => app.server.close(ok))
  s.db.close()
  rmSync(root, { recursive: true, force: true })
}
