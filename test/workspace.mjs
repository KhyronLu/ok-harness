import { chromium, webkit } from 'playwright'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { database } from '../server/store.mjs'
import { web, ticket } from '../server/web.mjs'
import { rememberLocal } from '../server/projects.mjs'
const dir = mkdtempSync(join(tmpdir(), 'okh-workspace-'))
const folder = join(dir, '纸飞机')
mkdirSync(folder)
const git = (...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Demo',
      '-c',
      'user.email=test@localhost',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: folder, stdio: 'pipe', encoding: 'utf8' },
  ).trim()
git('init', '--template=', '-b', 'main')
writeFileSync(join(folder, 'plan.md'), '## 发布计划\n\n先验收离线编辑。')
writeFileSync(
  join(folder, 'report.html'),
  '<h1>验收报告</h1><b>已合并</b><script>document.body.innerHTML="bad"</script><img src="https://unwanted.invalid/pixel">',
)
git('add', 'plan.md', 'report.html')
git('commit', '-m', 'test')
git('branch', 'review/mobile')
const s = database(dir)
const project = await rememberLocal(s, folder)
const registration = s.get('registered:' + project.id)
registration.linked.deferGit = true
s.set('registered:' + project.id, registration)
const agents = ['codex', 'antigravity'].map((id, i) => ({
  id,
  name: i ? 'Antigravity' : 'Codex',
  model: 'test',
  models: [
    {
      id: 'test',
      label: i ? 'Gemini Neon' : 'GPT-6.3 Astra',
      defaultEffort: 'medium',
      efforts: [{ value: 'medium' }, { value: 'high' }],
    },
  ],
}))
const r = s.create({ topic: '设计离线编辑与多端同步', project: project.id, members: ['codex'], kind: 'chat' })
s.post(r, 'me', '如果平板和手机同时编辑，重新联网后怎么处理？')
const saved = s.post(
  r,
  'codex',
  '## 先保留两个版本\n\n同步之前，先在本机保存一份草稿。\n\n每次保存都带上 **版本号**，只在服务端版本一致时写入。否则，把两个版本并排列出，让用户选取。\n\n- 离线时允许继续编辑\n- 联网后比较时间和版本号\n\n[查看发布计划](plan.md) · [在线文档](https://example.org/guide) · [静态报告](report.html)',
)
const calls = [],
  errors = []
const app = web(s, resolve('dist'), {
  load: async () => ({ agents, projects: [] }),
  historyList: async () => ({ items: [] }),
  ask: async (id, prompt) => {
    calls.push({ id, prompt })
    // Fixed example replies make both halves of the review visible without
    // calling a real model or publishing anyone's conversation.
    if (prompt.includes('群聊成员：')) {
      if (prompt.includes('你负责汇总'))
        return '**按段落合并，冲突时保留两个版本。** Codex 设计合并规则，Antigravity 验证断网重连。同一段同时改，两个版本都应能找回。'
      if (prompt.includes('点名回应'))
        return id === 'codex'
          ? '同意 Antigravity 按段落合并。还要检查跨段移动，避免同一段出现两次。'
          : 'Codex 的版本号能发现冲突，但每次都让人选太频繁。只提示有重叠的段落。'
      return id === 'codex'
        ? '每次保存带上版本号。发现冲突时保留副本，让用户选。'
        : '按段落记录变动，不同段落可以直接合并。'
    }
    return '可以让两个设备各改一行，再同时联网，确认旧稿依然能找回。'
  },
})
await app.refresh()
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok))
const engine = process.env.OKH_WEBKIT
  ? await webkit.launch()
  : await chromium.launch({ channel: process.env.OKH_BROWSER || 'chrome' })
const p = await engine.newPage({ viewport: { width: 1440, height: 890 } })
p.setDefaultTimeout(7000)
let branchReads = 0
p.on('request', (r) => {
  if (r.url().endsWith('/api/branches')) branchReads++
})
p.on('pageerror', (e) => errors.push(e.message))
const shots = process.env.OKH_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const snap = async (name) => {
  if (shots) await p.screenshot({ path: join(shots, name + '.png') })
}
const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
const main = p.locator('.center .box textarea')
const anchor = p.locator('.answer .rich p').nth(1)
async function highlight(selector) {
  await selector.scrollIntoViewIfNeeded()
  await selector.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await p.locator('.selection-float').waitFor()
}
async function drag(selector, amount, fraction = 0.15) {
  const el = p.locator(selector)
  const box = await el.locator('.divider').boundingBox(),
    old = (await el.boundingBox()).width
  const y = box.y + box.height * fraction
  assert(box.width >= 8 && box.height >= p.viewportSize().height - 5)
  await p.mouse.move(box.x + 5, y)
  await p.mouse.down()
  await p.mouse.move(box.x + 5 + amount, y, { steps: 10 })
  await p.mouse.up()
  const value = (await el.boundingBox()).width
  const delta = selector === 'nav' ? amount : -amount
  assert(Math.abs(value - old - delta) < 3, selector + ' drag ' + old + ' to ' + value)
  assert.equal(await p.locator('body.resizing').count(), 0)
  return value
}
async function fit() {
  assert(
    await p.evaluate(() =>
      [...document.querySelectorAll('.center,.timeline,.box,.stream,.side-chat,.side-feed')].every(
        (el) => el.scrollWidth <= el.clientWidth + 2,
      ),
    ),
  )
}
const selectRoom = () =>
  p.addInitScript((id) => {
    if (window !== top) return
    localStorage.room = id
    localStorage.theme = 'dark'
  }, r.id)
try {
  await selectRoom()
  await p.goto('http://127.0.0.1:' + app.server.address().port + '/#' + ticket(s))
  await main.waitFor()
  const size = async (selector) => (await p.locator(selector).boundingBox()).width
  const defaults = await Promise.all(['nav', 'aside'].map(size))
  const left = await drag('nav', 60, 0.61),
    right = await drag('aside', -66, 0.93)
  await snap('divider-wide')
  await drag('nav', -40, 0.93)
  await drag('aside', 40, 0.04)
  await drag('nav', 40, 0.04)
  await drag('aside', -40, 0.56)
  await p.reload()
  await main.waitFor()
  assert.equal((await p.locator('nav').boundingBox()).width, left)
  assert.equal((await p.locator('aside').boundingBox()).width, right)
  for (const handle of await p.locator('.divider').all()) await handle.dblclick()
  for (const [n, selector] of ['nav', 'aside'].entries()) {
    const handle = p.locator(selector + ' .divider')
    assert(Math.abs((await size(selector)) - defaults[n]) < 1)
    await handle.press('Home')
    assert.equal(await size(selector), Number(await handle.getAttribute('aria-valuemin')))
    await handle.press('End')
    assert.equal(await size(selector), Number(await handle.getAttribute('aria-valuemax')))
    assert((await size('.center')) >= 437)
    await handle.press('Enter')
    assert(Math.abs((await size(selector)) - defaults[n]) < 1)
  }
  assert.equal(branchReads, 0)
  await click('选择 Git 分支')
  await p.getByLabel('搜索分支').waitFor()
  assert.equal(branchReads, 1)
  await snap('branches')
  await p.getByLabel('搜索分支').fill('mobile')
  await click('切换到 review/mobile')
  assert.equal(git('branch', '--show-current'), 'main')
  await click('确认切换')
  await p.locator('.branch-line button').filter({ hasText: 'review/mobile' }).waitFor()
  assert.equal(git('branch', '--show-current'), 'review/mobile')
  await main.fill('保留这份草稿')
  let external = 0
  p.on('popup', () => external++)
  await p.context().route('https://example.org/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="zh"><meta charset="utf-8"><style>body{background:#202020;color:#eee;font:16px/1.7 system-ui;padding:1em 2em}p{color:#ccc}small{color:#aecff9}</style><small>示例文档 / 版本管理</small><h2>合并前先保存草稿</h2><p>当设备重新联网时，比较版本号，再决定要不要合并。</p></html>',
    }),
  )
  await p.getByText('在线文档', { exact: true }).click()
  await p.frameLocator('iframe[title=网页预览]').getByText('合并前先保存草稿').waitFor()
  assert.equal(external, 0)
  const previewWidth = await drag('aside.browser-pane', -45, 0.3)
  await drag('aside.browser-pane', 85, 0.96)
  await drag('aside.browser-pane', -85, 0.5)
  assert.equal(await size('aside.browser-pane'), previewWidth)
  await snap('divider-preview')
  await main.waitFor()
  // A generic form style used to put the lock above the address on WebKit.
  const checkAddress = async () => {
    const box = await p.locator('.web-address').boundingBox()
    const field = await p.getByLabel('网址', { exact: true }).boundingBox()
    const lock = await p.locator('form.web-address svg').boundingBox()
    assert.ok(box.height <= 32 && box.height >= 26)
    assert.ok(Math.abs(field.y + field.height / 2 - box.y - box.height / 2) < 1)
    if (lock)
      assert.ok(
        lock.x + lock.width <= field.x && Math.abs(lock.y + lock.height / 2 - field.y - field.height / 2) < 1,
      )
  }
  await checkAddress()
  await click('放大预览')
  await checkAddress()
  await click('恢复预览')
  await click('打开方式')
  const other = p.locator('.open-method a')
  assert.equal(await other.getAttribute('href'), 'https://example.org/guide')
  assert.equal(await other.getAttribute('target'), '_blank')
  await fit()
  if (shots) await p.locator('.toast').waitFor({ state: 'hidden', timeout: 9000 })
  await snap('browser')
  const [popup] = await Promise.all([p.context().waitForEvent('page'), other.click()])
  await popup.getByText('合并前先保存草稿').waitFor()
  assert.equal(popup.url(), 'https://example.org/guide')
  await popup.close()
  assert.equal(external, 1)
  await click('查看发布计划')
  await p.locator('.doc-markdown h2').waitFor()
  assert.equal(await p.locator('.tab-items>div').count(), 2)
  await click('打开方式')
  await click('查看源码')
  assert.match(await p.locator('.doc-plain').innerText(), /^## 发布计划/)
  await click('静态报告')
  await p.frameLocator('iframe[title=静态报告]').getByText('验收报告').waitFor()
  await click('放大预览')
  await click('恢复预览')
  await click('新标签页')
  const addr = p.getByLabel('网址', { exact: true })
  await addr.fill('https://example.org/another')
  await addr.press('Enter')
  await p.frameLocator('iframe[title=网页预览]').getByText('合并前先保存草稿').waitFor()
  await addr.fill('https://example.org/second')
  await addr.press('Enter')
  await click('后退')
  await p.waitForFunction(
    () => document.querySelector('iframe[title=网页预览]')?.src === 'https://example.org/another',
  )
  await click('前进')
  await click('关闭预览')
  assert.equal(await main.inputValue(), '保留这份草稿')
  assert.equal(external, 1)
  await highlight(anchor)
  await snap('selection')
  await click('添加到对话')
  const note = p.getByLabel('引用评论')
  await note.fill('多端同时保存时，怎么发现冲突？')
  await snap('annotation')
  await note.press('Enter')
  await p.locator('.draft-quotes').waitFor()
  assert.equal(await main.inputValue(), '保留这份草稿')
  await click('编辑引用 1')
  await note.fill('请解释版本号。')
  await click('确认添加')
  await highlight(p.locator('.answer .rich li').first())
  await click('添加到对话')
  await click('确认添加')
  assert.equal(await p.locator('.draft-quotes [role=listitem]').count(), 2)
  await click('移除引用 2')
  assert.equal(calls.length, 0)
  await highlight(anchor)
  await click('在侧边聊天中提问')
  const ask = p.getByLabel('侧边提问', { exact: true })
  const sideWidth = await drag('aside.side-chat', -48, 0.93)
  await ask.fill('怎么设计测试？')
  await click('关闭侧边聊天')
  await click('侧边聊天')
  assert.equal(await ask.inputValue(), '怎么设计测试？')
  assert.equal(await size('aside.side-chat'), sideWidth)
  assert.equal(await p.evaluate(() => Number(localStorage['pane:browser'])), Math.round(previewWidth))
  await drag('aside.side-chat', 48, 0.64)
  await p.getByLabel('侧聊成员').selectOption('antigravity')
  await click('发送侧边提问')
  await p.locator('.side-message:not(.own) .rich').waitFor()
  assert.equal(calls[0].id, 'antigravity')
  assert.match(calls[0].prompt, /服务端版本一致/)
  assert.doesNotMatch(calls[0].prompt, /保留这份草稿|平板|先在本机保存|解释版本号/)
  assert.equal(s.read(r.id).length, 2)
  assert.equal(await main.inputValue(), '保留这份草稿')
  await fit()
  await snap('side-chat')
  await ask.fill('能举例吗？')
  await ask.press('Enter')
  await p.locator('.side-message:not(.own)').nth(1).waitFor()
  assert.match(calls[1].prompt, /怎么设计测试/)
  assert.match(calls[1].prompt, /服务端版本一致/)
  await click('关闭侧边聊天')
  await click('选择访问权限')
  await p.locator('.access-option').filter({ hasText: '项目读写' }).click()
  await click('发送')
  await p.locator('.mine .quoted').waitFor()
  // The project is snapshotted before a turn that may write to it.
  for (let i = 0; i < 200 && s.read(r.id).length < 4; i++) await new Promise((ok) => setTimeout(ok, 20))
  assert.equal(s.read(r.id).at(-2).quotes[0].comment, '请解释版本号。')
  assert.match(calls[2].prompt, /请解释版本号/)
  await p.reload()
  await click('侧边聊天')
  await p.locator('.side-message:not(.own)').nth(1).waitFor()
  await click('关闭侧边聊天')
  await click('设置')
  await p.getByLabel('选中消息时').selectOption('reply')
  await p.keyboard.press('Escape')
  await main.fill('下一条草稿')
  await highlight(anchor)
  await p.getByLabel('快捷回复', { exact: true }).fill('再给一个最短的验证步骤。')
  await snap('quick-reply')
  await click('发送快捷回复')
  await p.locator('.mine .quoted').nth(1).waitFor()
  assert.equal(await main.inputValue(), '下一条草稿')
  assert.equal(s.read(r.id).at(-2).quotes[0].seq, saved.seq)
  await click('选择模型与推理强度')
  await click('Antigravity 的模型')
  await snap('agent-switch')
  await p.getByLabel('搜索所有模型和成员').fill('Gemini')
  await click('Antigravity · Gemini Neon')
  await click('High')
  await p.getByText('撤销切换').waitFor()
  assert.equal(await main.inputValue(), '下一条草稿')
  assert.equal(s.room(r.id).members[0], 'antigravity')
  assert.match(await p.locator('.access-trigger').innerText(), /沙盒/)
  await click('撤销切换')
  await p.locator('.model-trigger').filter({ hasText: 'GPT' }).waitFor()
  assert.match(await p.locator('.access-trigger').innerText(), /只读/)
  await click('选择模型与推理强度')
  await click('Antigravity 的模型')
  await click('Antigravity · Gemini Neon')
  await click('High')
  await p.getByText('撤销切换').waitFor()
  await main.press('Enter')
  await p.locator('.answer .speaker b').filter({ hasText: 'Antigravity' }).waitFor()
  assert.match(calls.at(-1).prompt, /保留这份草稿/)
  assert.equal(s.room(r.id).members[0], 'antigravity')
  await snap('handoff')
  await p.setViewportSize({ width: 1440, height: 990 })
  await click('建群讨论')
  await p.locator('.group-form input[name=discuss]').check()
  await p.locator('.group-form textarea').fill('如何减少手动合并，又能保住两端的草稿？')
  await p.getByLabel('首轮汇总人').selectOption('codex')
  await click('创建群聊')
  await p.locator('.speaker small').filter({ hasText: '汇总分工' }).waitFor()
  assert.match(calls.at(-1).prompt, /下一条草稿/)
  assert.equal(calls.at(-1).id, 'codex')
  assert.match(calls.at(-1).prompt, /跨段移动/)
  assert.match(calls.at(-1).prompt, /重叠的段落/)
  assert.equal(s.rooms().find((x) => x.group).contextSource.id, r.id)
  await fit()
  await snap('consensus')
  await click('查看原对话')
  await anchor.waitFor()
  await p.evaluate(() => (localStorage.selectionStyle = 'menu'))
  await p.setViewportSize({ width: 390, height: 812 })
  await main.waitFor()
  await highlight(anchor)
  await click('添加到对话')
  await p.getByLabel('引用评论').waitFor()
  const box = await p.locator('.selection-float').boundingBox()
  assert(box.x >= 0 && box.x + box.width <= 390)
  await p.keyboard.press('Escape')
  await p.locator('.selection-float').waitFor({ state: 'hidden' })
  await click('侧边聊天')
  await p.locator('.side-message').first().waitFor()
  await fit()
  await snap('side-chat-mobile')
  await click('关闭侧边聊天')
  assert.deepEqual(errors, [])
  console.log(
    'Resize, quotes, numbered comments, isolated side discussions, quick reply and phone layout passed',
  )
} catch (e) {
  await snap('workspace-error')
  console.log(errors)
  throw e
} finally {
  await engine.close()
  app.server.close()
  s.db.close()
  rmSync(dir, { recursive: true, force: true })
}
