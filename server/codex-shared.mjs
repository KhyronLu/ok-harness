// Local desktop transport. Never spawn Codex, pass through a URL from the UI,
// or replay a write on a new socket. Losing a response is not a negative ACK.
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import WebSocket from 'ws'
import pkg from '../package.json' with { type: 'json' }
import { check } from './store.mjs'
import { approvals, computerUse } from './codex-approvals.mjs'

const root = join(homedir(), '.codex')
const unavailable = '无法连接 Codex 本地 App Server。请打开并登录支持共享服务的客户端后重试，尚未发送。'
const uncertain = 'Codex 未确认提交结果，请先核对原会话。未自动重发。'
const occupied = '其他客户端正在使用此会话。请等任务结束或在占用端关闭此会话，再重新发送。'
const changed = 'Codex 原会话已变化，请同步后重新发送。'
const failure = (message, status = 409) => Object.assign(Error(message), { status })
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

function socketPath() {
  // Codex uses a symlink to a private temporary directory on macOS.
  const path = realpathSync(join(root, 'app-server-control', 'app-server-control.sock'))
  const file = statSync(path),
    parent = statSync(dirname(path))
  if (
    !file.isSocket() ||
    file.uid !== process.getuid() ||
    parent.uid !== process.getuid() ||
    parent.mode & 0o022 ||
    file.mode & 0o022 ||
    /[:?#%]/.test(path)
  )
    throw failure(unavailable, 422)
  return path
}

function rejection(method, error) {
  if (
    /already has an active writer|already (?:has an active turn|in use)|turn (?:is )?in progress|thread is busy/i.test(
      error.message,
    )
  )
    return failure(occupied)
  if (method === 'turn/steer') return failure('本轮刚刚结束或不接受补充，尚未发送。请再次发送。', 422)
  if (method === 'turn/start' || method === 'turn/interrupt')
    return failure('Codex 拒绝了本次操作，请核对原会话、模型和登录状态。', 422)
  return failure('Codex 无法打开此会话，请检查客户端版本、项目和登录状态。尚未发送。', 422)
}

export async function connectCodex(path = socketPath(), home = root) {
  const ws = new WebSocket('ws+unix://' + path + ':/', {
    handshakeTimeout: 2500,
    perMessageDeflate: false,
    maxPayload: 24e6,
  })
  const requests = new Map()
  let serial = 0,
    closed = false
  const client = {
    call,
    close,
    reply(id, result) {
      if (closed) return
      const error = result === undefined ? { code: -32601, message: 'Request unavailable' } : undefined
      ws.send(JSON.stringify({ id, result, error }), (err) => {
        if (err) close()
      })
    },
    get closed() {
      return closed
    },
  }
  function close() {
    if (closed) return
    closed = true
    for (const { method, reject, timer } of requests.values()) {
      clearTimeout(timer)
      reject(
        ['turn/start', 'turn/steer', 'turn/interrupt'].includes(method) ? failure(uncertain) : failure(unavailable, 422),
      )
    }
    requests.clear()
    ws.terminate()
    client.onClose?.()
  }
  function call(method, params) {
    if (closed) throw failure(unavailable, 422)
    return new Promise((resolve, reject) => {
      const id = ++serial
      requests.set(id, { method, resolve, reject, timer: setTimeout(close, 15000) })
      ws.send(JSON.stringify({ method, id, params }), (error) => {
        if (error) close()
      })
    })
  }
  ws.on('error', close)
  ws.on('close', close)
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw)
      if (msg.method) {
        if (msg.id == null) client.onEvent?.(msg.method, msg.params)
        else if (client.onRequest) client.onRequest(msg)
        else client.reply(msg.id)
        return
      }
      const entry = requests.get(msg.id)
      if (!entry) return
      if (!msg.error && !msg.result) return close()
      requests.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) entry.reject(rejection(entry.method, msg.error))
      else entry.resolve(msg.result)
    } catch {
      close()
    }
  })
  try {
    await new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('close', () => reject(failure(unavailable, 422)))
    })
    const init = await call('initialize', {
      clientInfo: { name: 'ok_harness', title: 'OK Harness', version: pkg.version },
      capabilities: { experimentalApi: true },
    })
    check(init.codexHome && realpathSync(init.codexHome) === realpathSync(home), unavailable, 422)
    ws.send(JSON.stringify({ method: 'initialized', params: {} }))
    return client
  } catch (error) {
    close()
    throw error.status ? error : failure(unavailable, 422)
  }
}

async function models(call) {
  const { data } = await call('model/list', { limit: 100, includeHidden: false })
  return data
    .filter((m) => !m.hidden && /^gpt-[a-z0-9.-]{1,72}$/.test(m.model || m.id))
    .map((m) => ({
      id: m.model || m.id,
      label: m.displayName || m.id,
      isDefault: m.isDefault,
      defaultEffort: m.defaultReasoningEffort,
      efforts: (m.supportedReasoningEfforts || []).map(({ reasoningEffort }) => ({
        value: reasoningEffort,
        label: reasoningEffort,
      })),
    }))
}

export function sharedCodex(connect = connectCodex) {
  const active = new Map()
  let revision = 0
  let listener = () => {}
  // Snapshots taken around a turn that may write, so it can be undone.
  let undo = null
  const changedState = () => revision++
  function status(id, cwd) {
    const current = active.get(id)
    if (!current || current.cwd !== cwd || !current.prompts) return
    return { ...current.access, computer: current.computer, approval: current.prompts.current() }
  }
  function decide(id, cwd, decision) {
    const current = active.get(id)
    check(current?.prompts && current.cwd === cwd && !current.client.closed, '当前任务没有待处理的审批', 409)
    current.prompts.decide(decision)
    return { ok: true }
  }
  async function open() {
    try {
      return await connect()
    } catch (e) {
      throw e.status ? e : failure(unavailable, 422)
    }
  }
  async function read(operation) {
    const client = await open()
    try {
      return await operation(client.call)
    } finally {
      client.close()
    }
  }
  const list = () => read(models)
  const limits = () => read((call) => call('account/rateLimits/read', {}))
  function canInterrupt(threadId, turnId, cwd) {
    const entry = active.get(threadId)
    return !!entry && entry.turnId === turnId && entry.cwd === cwd && !entry.client.closed
  }
  async function submit({ threadId, native, cwd, text, choice, onCreated, command = 'send', phone = false }) {
    const existing = !!threadId
    check(
      existing
        ? uuid.test(threadId) && native?.turn && ['vscode', 'appServer'].includes(native.client)
        : command === 'send' && onCreated,
      changed,
      409,
    )
    if (command === 'stop') {
      check(canInterrupt(threadId, native.turn, cwd), '只能停止由本机 Harness 发起的当前任务', 409)
      const entry = active.get(threadId)
      await entry.client.call('turn/interrupt', { threadId, turnId: entry.turnId })
      return { outcome: 'stopped' }
    }
    check(command === 'send' && text && cwd, changed)
    const running = active.get(threadId)
    if (running && !phone && !choice && running.prompts && running.cwd === cwd && running.turnId === native.turn) {
      // Join the answer this app started, under the permissions it already has.
      await running.client.call('turn/steer', {
        threadId,
        expectedTurnId: running.turnId,
        input: [{ type: 'text', text, text_elements: [] }],
      })
      return { outcome: 'steered', threadId, turnId: running.turnId }
    }
    check(!running, '本轮仍在运行，请等待回复或停止任务。', 409)
    check(!native?.running, occupied, 409)
    const client = await open()
    const { call } = client
    let watching = false,
      mark,
      finished = false
    const settle = () => {
      if (!mark || finished) return
      finished = true
      void undo.finish(mark, 'codex:' + threadId, { member: 'codex' }).then(changedState, () => {})
    }
    try {
      if (choice) {
        const model = (await models(call)).find((m) => m.id === choice.model)
        check(
          model && (!choice.effort || model.efforts.some((e) => e.value === choice.effort)),
          'Codex 当前不支持所选模型或推理强度，请刷新后重选',
          422,
        )
      }
      // Let the desktop service choose the account/project defaults.
      const session = existing
        ? await call('thread/resume', { threadId, excludeTurns: true })
        : await call('thread/start', {
            cwd,
            ephemeral: false,
            historyMode: 'paginated',
            model: choice?.model,
          })
      const t = session.thread
      check(
        t &&
          uuid.test(t.id) &&
          !t.ephemeral &&
          !t.parentThreadId &&
          t.cwd === cwd &&
          session.cwd === cwd &&
          (existing
            ? t.id === threadId && t.source === native.client
            : ['appServer', 'vscode'].includes(t.source)),
        changed,
        422,
      )
      threadId = t.id
      const sandbox = session.sandbox?.type
      const policy = session.approvalPolicy
      check(
        ['readOnly', 'workspaceWrite', 'dangerFullAccess', 'externalSandbox'].includes(sandbox) &&
          (['untrusted', 'on-request', 'on-failure', 'never'].includes(policy) ||
            (policy?.granular && typeof policy.granular === 'object' && !Array.isArray(policy.granular))),
        '无法确认 Codex 当前权限，请在原端核对后重试',
        422,
      )
      const access = {
        sandbox,
        policy: typeof policy === 'string' ? policy : 'granular',
        reviewer: session.approvalsReviewer,
      }
      check(t.status?.type !== 'active', occupied, 409)
      if (existing) {
        const { data } = await call('thread/turns/list', {
          threadId,
          limit: 1,
          itemsView: 'summary',
          deferImages: true,
          sortDirection: 'desc',
        })
        check(data[0]?.status !== 'inProgress', occupied, 409)
        check(
          data[0]?.id === native.turn && ['completed', 'interrupted', 'failed'].includes(data[0].status),
          changed,
          409,
        )
      } else onCreated(threadId)
      // A request can race the turn/start ACK. Bind it only once we have
      // the assigned turn ID, on this very connection.
      const early = []
      if (!phone)
        client.onRequest = (msg) => {
          if (early.length < 32 && msg.params?.threadId === threadId) early.push(msg)
          else client.reply(msg.id)
        }
      const completed = new Set()
      if (!phone && sandbox !== 'readOnly') mark = await undo?.begin(cwd)
      client.onEvent = (method, params) => {
        if (params?.threadId !== threadId) return
        const current = active.get(threadId)
        if (method === 'turn/completed') {
          if (!watching) completed.add(params.turn?.id)
          else if (current?.turnId === params.turn?.id) {
            settle()
            client.close()
            const kind = { completed: 'done', failed: 'failed' }[params.turn.status]
            if (kind) listener(threadId, kind)
          }
        }
        if (!watching) {
          if (
            !phone &&
            early.length < 32 &&
            ['item/started', 'item/completed', 'serverRequest/resolved'].includes(method)
          )
            early.push({ method, params })
          return
        }
        if (!current || current.client !== client) return
        current.prompts?.event(method, params)
        if (current.turnId !== params.turnId) return
        if (
          params.item?.type === 'mcpToolCall' &&
          computerUse(params.item.server) &&
          ['item/started', 'item/completed'].includes(method)
        ) {
          current.computer =
            method === 'item/started'
              ? 'running'
              : params.item.status === 'completed'
                ? 'completed'
                : 'failed'
          changedState()
        }
        // Only publish assistant text for this turn. Reasoning, tool payloads
        // and notifications for other threads never enter the UI.
        // Completed commentary is already in the activity feed.
        if (
          method === 'item/completed' &&
          params.item?.phase === 'commentary' &&
          current.item === params.item.id
        ) {
          current.preview = ''
          current.item = undefined
        }
        if (method === 'item/started' && params.item?.type === 'agentMessage') {
          current.item = params.item.id
          current.preview = ''
        }
        if (
          method === 'item/agentMessage/delta' &&
          current.item &&
          current.item === params.itemId &&
          typeof params.delta === 'string' &&
          current.preview.length < 60000
        )
          current.preview += params.delta.slice(0, 60000 - current.preview.length)
      }
      const { turn } = await call('turn/start', {
        threadId,
        input: [{ type: 'text', text, text_elements: [] }],
        model: choice?.model,
        effort: choice?.effort || undefined,
        // Omit BOTH overrides on Mac. Rebuilding a sandbox from its legacy
        // projection would discard named profiles and custom filesystem rules.
        ...(phone
          ? { approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false } }
          : {}),
      })
      check(turn?.id, uncertain, 409)
      if (!client.closed && !completed.has(turn.id) && turn.status === 'inProgress') {
        const timer = setTimeout(client.close, 30 * 60 * 1000).unref()
        let asked
        const prompts = phone
          ? null
          : approvals(client, threadId, turn.id, cwd, () => {
              changedState()
              // Unanswered requests are refused after a few minutes.
              const next = active.get(threadId)?.prompts?.current()?.key
              if (next && next !== asked) listener(threadId, 'approval')
              asked = next
            })
        active.set(threadId, { client, turnId: turn.id, cwd, prompts, access })
        client.onClose = () => {
          clearTimeout(timer)
          // The connection was lost while Codex may still be writing.
          if (mark && !finished) undo.cancel(mark)
          prompts?.dispose()
          if (active.get(threadId)?.client === client) active.delete(threadId)
          changedState()
        }
        watching = true
        changedState()
        if (prompts) {
          client.onRequest = prompts.request
          for (const msg of early) {
            if (msg.id != null) prompts.request(msg)
            else client.onEvent(msg.method, msg.params)
          }
          early.length = 0
        }
      } else if (completed.has(turn.id) || turn.status !== 'inProgress') settle()
      return { outcome: 'sent', threadId, turnId: turn.id }
    } finally {
      if (!watching) client.close()
      if (!watching && mark && !finished) undo.cancel(mark)
    }
  }
  function preview(id, turn) {
    const entry = active.get(id)
    if (entry?.turnId === turn) return entry?.preview
  }
  return {
    list,
    limits,
    canInterrupt,
    submit,
    preview,
    status,
    decide,
    get revision() {
      return revision
    },
    pending: (id) => !!active.get(id)?.prompts?.current(),
    close: () => {
      for (const { client } of active.values()) client.close()
    },
    owns: (id) => active.has(id),
    listen: (fn) => {
      listener = fn
    },
    track: (value) => {
      undo = value
    },
  }
}
