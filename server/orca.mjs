import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { bin, cleanEnv, answer } from './local.mjs'
import { check, line } from './store.mjs'
const exec = promisify(execFile)
export const base = ['codex', 'antigravity', 'dsh']
export async function orca(...args) {
  const { stdout } = await exec(
    bin('orca'),
    [...args, ...(args[0] === 'open' ? [] : ['--environment', 'local']), '--json'],
    { timeout: 90000, maxBuffer: 8e6, env: cleanEnv() },
  ).catch((e) => ({ stdout: e.stdout }))
  let packet
  try {
    packet = JSON.parse(stdout)
  } catch {}
  check(packet?.ok, 'Orca · ' + (packet?.error?.code || '无法连接，请打开 Orca 并核对项目权限'), 502)
  return packet.result
}
export async function inventory() {
  const direct = answer('dsh', '', null, AbortSignal.timeout(10000), undefined, true).catch(() => [])
  const [a, b, w, p, ...models] = await Promise.all(
    [
      orca('agent', 'installed'),
      orca('bot', 'list'),
      orca('worktree', 'list'),
      orca('repo', 'list'),
      ...base.map((id) => orca('agent', 'models', '--agent', id)),
    ].map((p) => p.catch(() => null)),
  )
  const projects = (w?.worktrees || []).flatMap((t) => {
    const repo = p?.repos.find((r) => r.id === t.repoId && r.kind === 'git')
    return repo && t.hostId === 'local' && !t.isBare && t.branch
      ? [
          {
            id: t.id,
            repo: t.repoId,
            name: repo.displayName,
            branch: t.branch.replace('refs/heads/', ''),
            main: t.isMainWorktree,
          },
        ]
      : []
  })
  const directModels = await direct
  if (directModels.length) models[2] = { models: directModels }
  if (!models[1]?.models?.length)
    models[1] = {
      models: await answer('antigravity', '', null, AbortSignal.timeout(9000), undefined, true).catch(
        () => [],
      ),
    }
  const agents = base.map((id, i) => {
    const choices = (models[i]?.models || [])
      .filter((m) => !/claude|anthropic|workbuddy\/auto/i.test(m.id + m.label))
      .map((m) => ({ id: m.id, label: m.label }))
    const preferred =
      id === 'dsh'
        ? choices.find((m) => m.id.includes('deepseek-account'))
        : choices.find((m) => m.id === models[i]?.models.find((o) => o.isDefault)?.id)
    return {
      id,
      name: ['Codex', 'Antigravity', 'DeepSeek'][i],
      models: choices,
      model: preferred?.id || choices[0]?.id || '',
      native: !!a?.agents.some((x) => x.id === id),
    }
  })
  const deep = agents.find((a) => a.id === 'dsh')
  const wb = deep.models.filter((m) =>
    /workbuddy\/(hy4|glm-|kimi-|minimax-|deepseek-|step-|mimo-|space-bunny)/i.test(m.id),
  )
  if (wb.length)
    agents.push({
      id: 'workbuddy',
      provider: 'dsh',
      name: 'WorkBuddy',
      models: wb,
      model: wb.find((m) => m.id.includes('hy4flash-free'))?.id || wb[0].id,
      native: deep.native,
    })
  deep.models = deep.models.filter((m) => !m.id.includes('workbuddy/') && !m.id.includes('magpie-responses'))
  if (!deep.models.some((m) => m.id === deep.model)) deep.model = deep.models[0]?.id || ''
  for (const bot of b?.bots || [])
    if (!bot.server && !bot.paused && base.includes(bot.agent))
      agents.push({ id: 'bot:' + bot.id, name: bot.name, role: bot.specialty, native: true, bot: true })
  return { online: !!a, projects, agents }
}
export async function nativeChat(id, project, model, body, session, onStart, signal) {
  if (!session) {
    const result = await orca(
      'agent',
      'launch',
      '--worktree',
      'id:' + project.id,
      '--agent',
      id,
      '--surface',
      'chat',
      ...(model ? ['--model', model] : []),
    )
    check(result.outcome.kind === 'structured', '请先在 Orca 启用聊天模式')
    session = result.outcome.sessionId
    onStart(session)
  }
  const key = 'orca_session_id:' + session
  const { receipt } = await orca('agent', 'send', key, body)
  for (let i = 0; i < 36; i++) {
    signal.throwIfAborted()
    const wait = await orca('agent', 'wait', receipt.requestId, '--timeout', '8')
    if (wait.status === 'timed_out') continue
    check(
      wait.status === 'done' && wait.outcome === 'success' && wait.turn !== 'shared',
      'Orca 未确认独立回复，请在原会话检查登录、额度或权限',
    )
    const history = await orca('agent', 'read', key)
    const last = history.entries.findLastIndex((m) => m.role === 'user')
    check(last >= 0 && history.entries[last].text.trim() === body.trim(), 'Orca 中会话已变化，请核对原窗口')
    return history.entries
      .slice(last + 1)
      .filter((m) => m.role === 'assistant')
      .map((m) => m.text)
      .join('\n')
  }
  throw new Error('Orca 尚未结束，请在原窗口检查权限')
}
export async function coordinator(project) {
  const { terminal } = await orca(
    'terminal',
    'create',
    '--worktree',
    'id:' + project.id,
    '--title',
    'OK Harness · Coordinator',
  )
  return terminal.handle
}
export async function botChat(id, project, subject, body, signal) {
  const handle = await coordinator(project)
  try {
    const sent = await orca(
      'orchestration',
      'send',
      '--from',
      handle,
      '--to',
      id,
      '--type',
      'question',
      '--subject',
      subject,
      '--body',
      body,
    )
    const messageId = sent.messageId || sent.id || sent.message?.id
    for (let i = 0; i < 90; i++) {
      await delay(2000, null, { signal })
      const { messages } = await orca('orchestration', 'inbox', '--terminal', handle, '--full')
      const reply = messages.find(
        (m) =>
          m.to_handle === handle &&
          m.body &&
          ((messageId && m.thread_id === messageId) || m.from_handle === id || m.type === 'reply'),
      )
      if (reply) return reply.body
    }
    throw new Error('请在 Orca Bot 中查看回复')
  } finally {
    await orca('terminal', 'close', '--terminal', handle).catch(() => {})
  }
}
const ops = (...args) => orca('orchestration', ...args)
export async function prepareRun(project, topic) {
  const from = await coordinator(project)
  const { runId } = await ops('run-create', '--from', from, '--objective', topic)
  return { from, runId }
}
export async function prepareTask(run, t, question) {
  const { taskId } = await ops(
    'task-create',
    '--from',
    run.from,
    '--run',
    run.runId,
    '--task-title',
    t.title,
    '--spec',
    t.spec,
  )
  const gate = question
    ? await ops('gate-create', '--task', taskId, '--from', run.from, '--question', line(question, 1000))
    : null
  return { taskId, gate }
}
export async function dispatch(run, t, project, model) {
  check((base.includes(t.target) || t.target === 'workbuddy') && t.taskId, '未选择执行成员')
  const args = [
    'worker-start',
    '--run',
    run.runId,
    '--from',
    run.from,
    '--task',
    t.taskId,
    '--worktree',
    'new-top-level',
    '--repo',
    'id:' + project.repo,
    '--base-branch',
    project.branch,
    '--setup',
    'skip',
    '--name',
    'okh-' + t.id.slice(0, 10),
    '--agent',
    t.target === 'workbuddy' ? 'dsh' : t.target,
  ]
  const result = await ops(...args, ...(model ? ['--model', model] : []))
  return { dispatchId: result.dispatchId, workspace: result.workspace, state: result.state }
}
export const resolveGate = (run, t, resolution) =>
  ops('gate-resolve', '--from', run.from, '--id', t.gate.gateId, '--resolution', line(resolution, 1000))
export const stopWorker = (t) => ops('worker-stop', '--dispatch', t.dispatchId)
export async function report(t) {
  const s = await ops('worker-show', '--dispatch', t.dispatchId)
  const read = await ops('worker-read', '--dispatch', t.dispatchId, '--source', 'transcript').catch(
    () => null,
  )
  const result = read?.transcript?.messages
    ?.filter((m) => m.role === 'assistant')
    .flatMap((m) => m.blocks.filter((b) => b.type === 'text').map((b) => b.text))
    .join('\n')
    .slice(-8000)
  const [{ messages }, { tasks }] = await Promise.all([
    ops('inbox', '--run', t.runId, '--full'),
    ops('task-list', '--run', t.runId),
  ])
  const task = tasks.find((x) => x.id === t.taskId)
  const mail = messages
    .filter((m) => m.from_handle === s.terminal || m.payload?.dispatchId === t.dispatchId)
    .filter((m) => m.type !== 'escalation')
    .map((m) => m.body)
    .filter(Boolean)
    .join('\n')
    .slice(-8000)
  return {
    state: ['completed', 'failed'].includes(task?.status)
      ? task.status
      : s.activity === 'blocked'
        ? 'blocked'
        : s.state,
    result: mail || result || '',
    activity: s.activity,
  }
}
