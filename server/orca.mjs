import { installed, command } from './runtime.mjs'
import { windows, localPath, samePath } from './windows.mjs'
import { parse } from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanEnv, answer, workBuddyModel } from './local.mjs'
import { codexModels } from './codex-history.mjs'
import { check, line } from './store.mjs'
const exec = promisify(execFile)
export const base = ['codex', 'antigravity', 'dsh']
// The desktop service runs one local workspace. A launch-time opt-out
// cannot be overridden by a paired browser or the in-app toggle.
let standalone = false
export const disableOrca = (disabled) => {
  standalone = disabled
}
const disabled = () => standalone || process.env.OKH_ORCA === 'off'
export async function orca(...args) {
  check(!disabled(), '已关闭 Orca，请使用本地项目或直连对话', 503)
  const { stdout } = await exec(
    ...command('orca', [...args, ...(args[0] === 'open' ? [] : ['--environment', 'local']), '--json']),
    {
      windowsHide: true,
      timeout: 90000,
      maxBuffer: 8e6,
      env: {
        ...cleanEnv(),
        ...(process.env.ORCA_USER_DATA_PATH ? { ORCA_USER_DATA_PATH: process.env.ORCA_USER_DATA_PATH } : {}),
      },
    },
  ).catch((e) => ({ stdout: e.stdout }))
  let packet
  try {
    packet = JSON.parse(stdout)
  } catch {}
  check(packet?.ok, 'Orca · ' + (packet?.error?.code || '无法连接，请打开 Orca 并核对项目权限'), 502)
  return packet.result
}
export async function projectList() {
  const [w, p] = await Promise.all([orca('worktree', 'list'), orca('repo', 'list')])
  return projectsFrom(w, p)
}
export function projectsFrom(w, p) {
  return (w?.worktrees || []).flatMap((t) => {
    const repo = p?.repos.find((r) => r.id === t.repoId)
    const path = localPath(t.path)
    if (
      !repo ||
      repo.hiddenAt ||
      !['git', 'folder'].includes(repo.kind) ||
      t.hostId !== 'local' ||
      t.isBare ||
      t.isArchived ||
      (windows ? !path || path === parse(path).root || samePath(path, homedir()) : [homedir(), '/'].includes(path))
    )
      return []
    return [
      {
        id: t.id,
        repo: t.repoId,
        name: repo.displayName,
        path,
        branch: t.branch?.replace('refs/heads/', '') || '',
        main: t.isMainWorktree,
        folder: repo.kind === 'folder',
      },
    ]
  })
}
export async function inventory({
  has = installed,
  callNative = orca,
  discover = answer,
  listCodex = codexModels,
  desktopClients = [],
} = {}) {
  const orcaInstalled = has('orca')
  const tools = new Set(base.filter((id) => has(id)))
  const direct = tools.has('dsh')
    ? discover('dsh', '', null, AbortSignal.timeout(18000), undefined, true).catch(() => [])
    : []
  const [a, b, w, p, ...models] =
    !orcaInstalled || disabled()
      ? []
      : await Promise.all(
          [
            callNative('agent', 'installed'),
            callNative('bot', 'list'),
            callNative('worktree', 'list'),
            callNative('repo', 'list'),
            ...base.map((id) => desktopClients.includes(id) ? Promise.resolve(null) : callNative('agent', 'models', '--agent', id)),
          ].map((p) => p.catch(() => null)),
        )
  const projects = projectsFrom(w, p)
  const [directModels, codex, antigravity] = await Promise.all([
    direct,
    desktopClients.includes('codex') || models[0]?.models?.length || !tools.has('codex') ? null : listCodex().catch(() => []),
    desktopClients.includes('antigravity') || models[1]?.models?.length || !tools.has('antigravity')
      ? null
      : discover('antigravity', '', null, AbortSignal.timeout(15000), undefined, true).catch(() => []),
  ])
  if (directModels.length)
    models[2] = {
      models: directModels.map((m) => {
        const known = models[2]?.models?.find((n) => n.id === m.id)
        return { ...known, ...m }
      }),
    }
  if (codex) models[0] = { models: codex }
  if (antigravity) models[1] = { models: antigravity }
  const agents = base.map((id, i) => {
    const choices = (models[i]?.models || [])
      .filter((m) => !/claude|anthropic|workbuddy\/auto/i.test(m.id + m.label))
      .map((m) => ({
        id: m.id,
        label: m.label,
        efforts: (m.efforts || [])
          .filter((o) => o.value && o.value !== 'default')
          .map((o) => ({ value: o.value, label: o.label })),
        defaultEffort: m.defaultEffort || m.declaredDefaultEffort || '',
      }))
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
      disabled: !tools.has(id) && !a?.agents.some((x) => x.id === id),
      installed: tools.has(id),
    }
  })
  const deep = agents.find((a) => a.id === 'dsh')
  const wb = deep.models.filter((m) => workBuddyModel(m.id))
  if (wb.length)
    agents.push({
      id: 'workbuddy',
      provider: 'dsh',
      name: 'WorkBuddy',
      models: wb,
      model: wb.find((m) => m.id.includes('hy4flash-free'))?.id || wb[0].id,
      native: deep.native,
      disabled: deep.disabled,
      installed: deep.installed,
    })
  deep.models = deep.models.filter((m) => !m.id.includes('workbuddy/') && !m.id.includes('magpie-responses'))
  if (!deep.models.some((m) => m.id === deep.model)) deep.model = deep.models[0]?.id || ''
  for (const bot of b?.bots || [])
    if (!bot.server && !bot.paused && base.includes(bot.agent) && !/claude|anthropic/i.test(bot.model || ''))
      agents.push({ id: 'bot:' + bot.id, name: bot.name, role: bot.specialty, native: true, bot: true })
  return { online: !!a && !!w && !!p, projects, agents, orcaInstalled, orcaDisabled: disabled() }
}
export async function launchChat(id, project, model, effort) {
  check(base.includes(id) && !/claude|anthropic/i.test(model || ''), '不支持该成员或模型')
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
    ...(effort ? ['--effort', effort] : []),
  )
  check(result.outcome?.kind === 'structured' && result.outcome.sessionId, '请先在 Orca 启用聊天模式')
  return result.outcome.sessionId
}
export async function sendChat(session, body) {
  const { receipt } = await orca('agent', 'send', 'orca_session_id:' + session, body)
  check(receipt?.requestId, 'Orca 未返回消息编号，请到原窗口确认')
  return receipt.requestId
}
// 'agent read' returns abbreviated, user-visible entries. Only accept a
// snapshot after checking both the original session and the echoed question.
export function orcaProgress(tools) {
  if (!tools) return
  const seen = new Set()
  return (rows, done) => {
    const lastText = rows.findLastIndex(
      (m) => m.kind === 'message' && m.role === 'assistant' && m.text?.trim(),
    )
    let boundary = -1
    for (const [i, row] of rows.entries()) {
      if (row.kind !== 'tool' && !(row.kind === 'message' && row.role === 'assistant')) continue
      const calls = row.kind === 'tool' ? [row] : Array.isArray(row.tools) ? row.tools : []
      if (calls.length && i < lastText) boundary = i
    }
    for (const [i, row] of rows.entries()) {
      if (row.kind !== 'tool' && !(row.kind === 'message' && row.role === 'assistant')) continue
      const calls = row.kind === 'tool' ? [row] : Array.isArray(row.tools) ? row.tools : []
      if (row.text && i <= boundary && !seen.has(i)) {
        tools.note(row.text)
        seen.add(i)
      }
      for (const [j, tool] of calls.entries()) {
        const name = String(tool?.name || '')
        const kind = /command|bash|shell|exec/i.test(name)
          ? 'execute'
          : /read|view|list.dir/i.test(name)
            ? 'read'
            : /grep|glob|search/i.test(name)
              ? 'search'
              : /edit|patch|write/i.test(name)
                ? 'edit'
                : 'tool'
        const status = /^(?:completed|success|succeeded|done)$/i.test(tool.state)
          ? 'completed'
          : /^(?:error|failed|cancelled)$/i.test(tool.state)
            ? 'failed'
            : undefined
        const args = { toolCallId: 'orca-' + i + '-' + j, kind, status, sessionUpdate: 'tool_call_update' }
        if (/^(denied|declined|rejected)$/i.test(tool.state)) tools.denied(args)
        else tools.acp(args)
      }
    }
    return done ? rows.slice(boundary + 1) : rows
  }
}
export async function readReply(session, body, requestId, seconds = 8, progress) {
  const wait = await orca('agent', 'wait', requestId, '--timeout', String(seconds))
  if (wait.status === 'timed_out') {
    if (progress) {
      const current = await orca('agent', 'read', 'orca_session_id:' + session, '--limit', '100').catch(
        () => null,
      )
      const index = current?.entries?.findLastIndex((m) => m.role === 'user' && m.kind === 'message')
      if (
        current?.orcaSessionId === session &&
        current.state === 'working' &&
        index >= 0 &&
        current.entries[index].text?.trim() === body.trim()
      )
        progress(current.entries.slice(index + 1), false)
    }
    return null
  }
  check(
    wait.status === 'done' && wait.outcome === 'success' && wait.turn !== 'shared',
    'Orca 未确认独立回复，请在原会话检查登录、额度或权限',
    409,
  )
  const history = await orca('agent', 'read', 'orca_session_id:' + session, '--limit', '100')
  const last = history.entries.findLastIndex((m) => m.role === 'user' && m.kind === 'message')
  check(
    history.orcaSessionId === session && last >= 0 && history.entries[last].text.trim() === body.trim(),
    'Orca 中会话已变化，请核对原窗口',
    409,
  )
  const rows = history.entries.slice(last + 1)
  const result = (progress ? progress(rows, true) : rows)
    .filter((m) => m.role === 'assistant' && m.kind === 'message')
    .map((m) => m.text)
    .join('\n')
    .trim()
  check(result, '原会话暂时没有回复文本，请前往 Orca 核对', 409)
  return result
}
export async function nativeChat(
  id,
  project,
  model,
  body,
  session,
  onStart,
  signal,
  previous,
  onSend,
  effort,
  tools,
) {
  const progress = orcaProgress(tools)
  if (!session) {
    session = await launchChat(id, project, model, effort)
    onStart(session)
  }
  signal.throwIfAborted()
  const requestId = previous?.requestId || (await sendChat(session, body))
  if (!previous && onSend) onSend(requestId)
  for (let i = 0; i < 36; i++) {
    signal.throwIfAborted()
    const result = await readReply(session, body, requestId, 8, progress)
    if (result !== null) return result
  }
  check(false, 'Orca 尚未结束，请在原窗口检查权限', 409)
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
  const result = await ops(
    ...args,
    ...(model ? ['--model', model] : []),
    ...(t.effort ? ['--effort', t.effort] : []),
  )
  return { dispatchId: result.dispatchId, workspace: result.workspace, state: result.state }
}
export const resolveGate = (run, t, resolution) =>
  ops('gate-resolve', '--from', run.from, '--id', t.gate.gateId, '--resolution', line(resolution, 1000))
export const cancelTask = (run, t) =>
  ops(
    'task-update',
    '--id',
    t.taskId,
    '--from',
    run.from,
    '--run',
    run.runId,
    '--status',
    'failed',
    '--result',
    'cancelled',
  )
export const stopWorker = (t) => ops('worker-stop', '--dispatch', t.dispatchId)
export async function startIsolatedChat(t, project, save) {
  const result = await orca(
    'worktree',
    'create',
    '--repo',
    'id:' + project.repo,
    '--base-branch',
    project.branch,
    '--name',
    'okh-' + t.id.slice(0, 10),
    '--setup',
    'skip',
    '--no-parent',
  )
  const workspace = result.worktree
  check(workspace?.id && workspace.repoId === project.repo && !workspace.isMainWorktree, '未能确认独立工作树')
  save({ workspace: workspace.id, branch: workspace.branch.replace('refs/heads/', '') })
  const session = await launchChat(t.target === 'workbuddy' ? 'dsh' : t.target, workspace, t.model, t.effort)
  save({ session })
  const requestId = await sendChat(session, t.spec)
  return { requestId, session, workspace: workspace.id }
}
async function taskRecord(t) {
  const { tasks } = await ops('task-list', '--run', t.runId, '--full')
  const task = tasks.find((item) => item.id === t.taskId)
  check(task, 'Orca 中未找到该任务', 502)
  return task
}
export async function reportChat(run, t) {
  check(t.requestId && t.session && run.runId === t.runId)
  const answer = await readReply(t.session, t.spec, t.requestId, 1)
  if (answer === null) {
    const { places } = await orca('agent', 'show', 'orca_session_id:' + t.session)
    const state = places.find((p) => p.worktreeId === t.workspace)?.state
    return { state: ['blocked', 'waiting'].includes(state) ? 'blocked' : 'dispatched', activity: state }
  }
  // A coordinator can report the result of its own task. A worker dispatch
  // must always settle via Orca's worker lifecycle instead.
  const result = answer.slice(0, 8000)
  let task = await taskRecord(t)
  if (['ready', 'pending'].includes(task.status)) {
    check(!task.dispatch_id && !task.dispatchId && !t.dispatchId, '任务已经派给 Worker', 409)
    await ops(
      'task-update',
      '--id',
      t.taskId,
      '--run',
      run.runId,
      '--from',
      run.from,
      '--status',
      'completed',
      '--result',
      result,
    )
    task = await taskRecord(t)
  }
  check(task.status === 'completed' && task.result === result, 'Orca 任务回读不一致，请核对原工作树', 409)
  return { state: 'completed', result: answer.slice(0, 60000), receipt: 'chat', activity: 'idle' }
}
export async function report(t) {
  const [s, task] = await Promise.all([ops('worker-show', '--dispatch', t.dispatchId), taskRecord(t)])
  check(s.taskId === t.taskId && s.runId === t.runId, 'Orca 派发与任务不匹配', 409)
  const settled = ['completed', 'failed'].includes(task.status)
  let receipt
  if (task.result)
    try {
      receipt = JSON.parse(task.result)
    } catch {}
  if (
    settled &&
    receipt?.provenance === 'worker_report' &&
    receipt.reportedBy === s.terminal &&
    receipt.body
  ) {
    return {
      state: task.status,
      activity: s.activity,
      result: receipt.body.slice(0, 60000),
      receipt: 'worker_done',
      messageId: receipt.messageId,
    }
  }
  const read = await ops('worker-read', '--dispatch', t.dispatchId, '--source', 'transcript').catch(
    () => null,
  )
  const result = read?.transcript?.messages
    ?.filter((m) => m.role === 'assistant')
    .flatMap((m) => m.blocks.filter((b) => b.type === 'text').map((b) => b.text))
    .join('\n')
    .slice(-8000)
  const { messages } = await ops('inbox', '--run', t.runId, '--full')
  const mail = messages.find(
    (m) =>
      m.type === 'worker_done' &&
      m.from_handle === s.terminal &&
      m.run_id === t.runId &&
      (!m.payload?.dispatchId || m.payload.dispatchId === t.dispatchId),
  )
  const blocked = s.waitingOnHuman === true || s.activity === 'blocked' || s.activity === 'waiting'
  return {
    state: settled
      ? task.status
      : ['failed', 'stopped', 'abandoned'].includes(s.state)
        ? 'failed'
        : blocked
          ? 'blocked'
          : 'dispatched',
    result: mail?.body || result || t.result || '',
    activity: s.activity,
    receipt: mail ? 'worker_done' : undefined,
    messageId: mail?.id,
  }
}
