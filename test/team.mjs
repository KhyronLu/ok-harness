import { registerFixtures } from './fixtures.mjs'
import { chromium } from 'playwright'
import { web, ticket } from '../server/web.mjs'
import { database } from '../server/store.mjs'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import { setTimeout as wait } from 'node:timers/promises'
const folder = mkdtempSync(join(tmpdir(), 'okh-team-'))
const path = join(folder, 'notes')
mkdirSync(path)
const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: path })
git('init', '-q')
writeFileSync(join(path, 'README.md'), '# Notes\n')
git('add', '.')
git('commit', '-qm', 'init')
const s = database(folder)
registerFixtures(s, [{ id: 'p', main: true, name: 'Notes', repo: 'notes', path }])
s.set('claude-method', 'mock')
s.set('persona:local:reviewer', {
  id: 'local:reviewer', name: 'Reviewer', persona: true, role: 'Review', provider: 'dsh', model: 'm',
})
const calls = []
const workPrompts = []
const prompts = []
let verdict = '通过'
let hold = null // while set, task calls wait until released or aborted
const inv = {
  projects: [{ id: 'p', main: true, name: 'Notes', branch: 'main', repo: 'notes', path }],
  agents: ['codex', 'antigravity', 'dsh'].map((id, i) => ({
    id,
    name: ['Codex', 'Antigravity', 'DeepSeek'][i],
    models: [{ id: 'm', label: 'Model' }],
    model: 'm',
  })),
}
const app = web(s, resolve('dist'), {
  load: async () => inv,
  ask: async (id, prompt, _m, signal, _d, _l, _e, options = {}) => {
    await wait(120)
    if (hold && prompt.includes('你的任务：')) {
      prompts.push([id, prompt])
      await new Promise((ok, no) => {
        hold.push(ok)
        signal?.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    }
    if (prompt.includes('仅返回 JSON 数组'))
      return JSON.stringify([
        { title: '实现离线保存', spec: '断网也能保存', target: 'codex' },
        { title: '审查边界', spec: '列出冲突', target: 'antigravity' },
      ])
    if (prompt.includes('你的任务：') || prompt.includes('你负责验收')) {
      workPrompts.push(prompt)
      calls.push([id, options.sandbox])
      if (options.sandbox === 'workspace-write') writeFileSync(join(options.cwd, 'store.js'), 'export {}\n')
      if (!prompt.includes('你的任务：'))
        return '### 验收\n- 离线保存：已完成，`npm test` 12 项通过。\n- 冲突审查：给出 3 个边界情况，建议补测试。\n\n验收结论：' + verdict
      return id === 'codex'
        ? '**做了什么**：在 `src/store.js` 加入离线队列，重开后按顺序回放。\n\n**改动文件**：`src/store.js`、`test/store.test.js`\n\n**验证**：`npm test` 12 项通过。'
        : '**审查结果**\n1. 两端同时删除同一条笔记\n2. 一端重命名、另一端编辑\n3. 设备时钟不一致导致顺序错误'
    }
    if (prompt.includes('你负责汇总'))
      return '方案：先离线保存。\n\n**分工建议**\n- Codex：实现离线队列\n- Antigravity：审查冲突边界'
    if (prompt.includes('交叉')) return id === 'codex' ? '同意 Antigravity 的提醒，队列要能去重。' : '补充：重连时先比较版本号。'
    return id === 'codex' ? '先保证断网时保存可靠，再做同步。' : '要重点验证两台设备同时修改的情况。'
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
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  p.setDefaultTimeout(6500)
  p.on('pageerror', (err) => errors.push(err.message))
  await p.goto(url + '#' + ticket(s))
  await p.getByRole('radio', { name: '群聊' }).click()
  assert.equal(await p.locator('.member-chip[aria-pressed=true]').count(), 2)
  await p.locator('.member-chip').filter({ hasText: 'Claude Code' }).click()
  await p.getByRole('button', { name: /^选择项目，/ }).click()
  await p.getByRole('dialog', { name: '选择项目' }).getByText('Notes', { exact: true }).click()
  await snap(p, 'team-home')
  await p.locator('.box textarea').fill('离线编辑怎么做？')
  await p.locator('.box textarea').press('Enter')
  await p.getByText('方案：先离线保存。').waitFor()
  await p.getByRole('button', { name: '让团队开工' }).click()
  assert.equal(await p.getByLabel('拆分人').locator('option[value="claude-code"]').count(), 0)
  await p.getByRole('button', { name: '拆分任务' }).click()
  await p.getByLabel('任务 2 负责人').waitFor()
  for (const label of ['任务 2 负责人', '验收人'])
    assert.equal(await p.getByLabel(label).locator('option[value="claude-code"]').count(), 1)
  assert.equal(await p.getByLabel('任务 1 负责人').inputValue(), 'codex')
  const start = p.getByRole('button', { name: '开始执行' })
  await p.getByText('允许 Codex 修改项目文件').click()
  assert.ok(await start.isDisabled())
  // The disabled button says why, and the confirmation is scrolled into view.
  await p.getByText('勾选上方的「我确认允许 Codex 修改」后才能开始。').waitFor()
  const confirmBox = p.getByRole('checkbox', { name: /我确认允许 Codex 修改/ })
  await p.waitForFunction(() => {
    const box = document.querySelector('.confirm-write')?.getBoundingClientRect()
    const foot = document.querySelector('.team-plan footer')?.getBoundingClientRect()
    return box && foot && box.bottom <= foot.top
  })
  await confirmBox.click()
  await p.getByText('正在检查项目工作区…').waitFor({ state: 'detached' })
  assert.equal(await p.locator('.tree-warning').count(), 0)
  await snap(p, 'team-plan')
  await start.click()
  await p.getByText('团队已完成，验收通过').waitFor()
  assert.deepEqual(calls, [
    ['codex', 'workspace-write'],
    ['antigravity', 'read-only'],
    ['codex', 'read-only'],
  ])
  await p.locator('.speaker', { hasText: '执行 · 实现离线保存' }).waitFor()
  await p.locator('.speaker', { hasText: '验收' }).first().waitFor()
  await p.locator('.team-bar .team-changes', { hasText: '1 处未提交的改动' }).click()
  await p.locator('.team-bar .team-changes li', { hasText: 'store.js' }).waitFor()
  await p.locator('aside .team-tasks').getByText('实现离线保存').waitFor()
  await snap(p, 'team-done')
  assert.equal(git('status', '--porcelain').length, 0)
  await p.locator('.team-bar').getByRole('button', { name: '应用到项目' }).click()
  await p.getByRole('button', { name: '确认应用' }).click()
  await p.locator('.team-bar').getByText('已应用到项目').waitFor()
  assert.match(String(git('status', '--porcelain')), /\?\? store.js/)

  // A second, read-only run steered while it works: a note, a skip, a redo.
  hold = []
  verdict = '不通过'
  calls.length = 0
  await p.getByRole('button', { name: '新一轮分工' }).click()
  await p.getByRole('button', { name: '拆分任务' }).click()
  await p.getByLabel('任务 2 负责人').waitFor()
  await p.getByRole('button', { name: '开始执行' }).click()
  await p.getByText('团队执行中').waitFor()
  await p.getByRole('button', { name: '带上补充重做「实现离线保存」' }).waitFor()
  const box = p.locator('.box textarea')
  assert.match(await box.getAttribute('placeholder'), /补充说明/)
  await box.fill('记得给离线队列补测试')
  await box.press('Enter')
  await p.locator('.note-tag').waitFor()
  await p.getByText('1 条补充说明').waitFor()
  await p.getByRole('button', { name: '跳过「审查边界」' }).click()
  await p.locator('.team-bar .team-steps li.skipped', { hasText: '审查边界' }).waitFor()
  await p.locator('.team-bar .team-steps li.running').hover()
  await snap(p, 'team-steer')
  assert.equal(prompts.length, 1)
  assert.doesNotMatch(prompts[0][1], /用户补充/)
  await p.getByRole('button', { name: '带上补充重做「实现离线保存」' }).click()
  for (let i = 0; i < 100 && prompts.length < 2; i++) await wait(30)
  assert.equal(prompts[1][0], 'codex')
  assert.match(prompts[1][1], /<用户补充>\n记得给离线队列补测试/)
  // A note still being typed when the run ends must not start a new round.
  await box.fill('这条还没发出去')
  const release = hold
  hold = null
  release.forEach((ok) => ok())
  // A verifier that says no must never look like a finished run.
  await p.getByText('验收没有通过', { exact: true }).waitFor()
  await p.locator('.team-bar .team-steps li.failed', { hasText: '验收 · 没有通过' }).waitFor()
  assert.equal(await p.locator('.team-bar .team-steps li.done', { hasText: '验收' }).count(), 0)
  await wait(400)
  await snap(p, 'team-rejected')
  const asked = prompts.length + calls.length
  await box.press('Enter')
  await p.getByText(/团队执行已经结束，这段补充没有发出/).waitFor()
  assert.equal(await box.inputValue(), '这条还没发出去')
  assert.equal(await p.locator('.message.mine', { hasText: '这条还没发出去' }).count(), 0)
  await box.fill('')
  assert.equal(prompts.length + calls.length, asked)
  assert.deepEqual(calls, [
    ['codex', 'read-only'],
    ['codex', 'read-only'],
  ])
  // Continue the skipped task. The previous note and completed report must
  // reach the remaining member and verifier, without re-running the first task.
  workPrompts.length = 0
  verdict = '通过'
  await p.getByRole('button', { name: '按意见返工' }).click()
  assert.equal(await p.getByLabel('任务 1 负责人').inputValue(), 'codex')
  await p.getByText(/返工时会带上验收意见/).waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.team-plan').waitFor({ state: 'detached' })
  await p.getByRole('button', { name: '继续未完成的 1 项' }).click()
  assert.equal(await p.getByLabel('任务 1 负责人').inputValue(), 'antigravity')
  assert.equal(await p.getByLabel('任务 2 负责人').count(), 0)
  await p.getByLabel('验收人').selectOption('claude-code')
  await start.click()
  await p.locator('.team-plan').waitFor({ state: 'detached' })
  await p.getByText('团队已完成，验收通过').waitFor()
  assert.deepEqual(calls.slice(2), [['antigravity', 'read-only'], ['claude-code', 'read-only']])
  assert.equal(workPrompts.length, 2)
  for (const prompt of workPrompts) {
    assert.match(prompt, /<用户补充>\n记得给离线队列补测试/)
    assert.match(prompt, /<已完成的分工>[\s\S]*重开后按顺序回放/)
    assert.match(prompt, /<上次验收意见>[\s\S]*验收结论：不通过/)
  }
  // A group with no automatic planner still has a usable manual entry.
  const page = await browser.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto(url + '#' + ticket(s))
  await page.getByRole('radio', { name: '群聊' }).click()
  for (const name of ['Codex', 'Antigravity', 'Claude Code', 'Reviewer'])
    await page.locator('.member-chip').filter({ hasText: name }).click()
  await page.getByRole('button', { name: /^选择项目，/ }).click()
  await page.getByRole('dialog', { name: '选择项目' }).getByText('Notes', { exact: true }).click()
  await page.locator('.box textarea').fill('审查测试方案')
  await page.locator('.box textarea').press('Enter')
  await page.getByRole('button', { name: '让团队开工' }).click()
  await page.getByText(/当前成员不支持自动拆分/).waitFor()
  assert.equal(await page.getByRole('button', { name: '拆分任务' }).count(), 0)
  await page.getByRole('button', { name: '自己写' }).click()
  assert.equal(await page.getByLabel('任务 1 负责人').locator('option').count(), 2)
  assert.deepEqual(errors, [])
  console.log('Home group, discussion, plan split, worktree check, write confirmation, ordered work, change summary, verification verdict, rework, notes, skip and redo passed')
} finally {
  await browser.close()
  app.server.close()
  rmSync(folder, { recursive: true, force: true })
}
