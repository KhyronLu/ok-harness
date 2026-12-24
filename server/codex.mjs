import pkg from '../package.json' with { type: 'json' }
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { realpathSync } from 'node:fs'
import { check } from './store.mjs'
import { samePath } from './windows.mjs'
import { command, cleanEnv } from './runtime.mjs'
import { tail } from './failures.mjs'

// Dedicated stdio child, with one outstanding request at a time. Never attach
// to the user's running Desktop thread. Discard unrelated account events.
export async function appServer(read, { signal, timeout = 22000, cwd } = {}) {
  const proc = spawn(...command('codex', ['app-server']), {
    windowsHide: true,
    cwd,
    env: cleanEnv('codex'),
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  proc.on('error', () => proc.stdout.destroy())
  proc.stdin.on('error', () => {})
  const stream = createInterface({ input: proc.stdout })
  const lines = stream[Symbol.asyncIterator]()
  const cancel = () => {
    proc.kill('SIGKILL')
    stream.close()
  }
  const end = setTimeout(cancel, timeout)
  signal?.addEventListener('abort', cancel, { once: true })
  let serial = 0
  function write(msg) {
    proc.stdin.write(JSON.stringify(msg) + '\n')
  }
  async function next() {
    while (true) {
      signal?.throwIfAborted()
      const { value, done } = await lines.next()
      check(!done && value.length < 24e6, 'Codex 未返回完整结果，请检查本机 CLI、登录或等待时间', 502)
      const msg = JSON.parse(value)
      if (msg.method && msg.id != null) {
        // An unattended UI cannot approve additional tool permissions.
        write({ id: msg.id, error: { code: -32601, message: 'Interactive access unavailable' } })
        continue
      }
      return msg
    }
  }
  async function call(method, params) {
    const id = ++serial
    write({ method, id, params })
    while (true) {
      const packet = await next()
      if (packet.method || packet.id !== id) continue
      check(!packet.error && packet.result, 'Codex 无法完成 ' + method + '，请检查版本、权限或登录', 502)
      return packet.result
    }
  }
  try {
    signal?.throwIfAborted()
    await call('initialize', {
      clientInfo: { name: 'ok_harness', title: 'OK Harness', version: pkg.version },
      capabilities: { experimentalApi: true },
    })
    write({ method: 'initialized', params: {} })
    return await read(call, next)
  } finally {
    signal?.removeEventListener('abort', cancel)
    clearTimeout(end)
    stream.close()
    proc.stdin.end()
    proc.kill()
    setTimeout(() => {
      if (proc.exitCode === null && !proc.signalCode) proc.kill('SIGKILL')
    }, 1500).unref()
  }
}

const policies = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  'danger-full-access': 'dangerFullAccess',
}
export function verifySandbox(session, requested, cwd) {
  const policy = session.sandbox
  check(
    policy && policies[requested] === policy.type && session.approvalPolicy === 'never',
    'Codex 没有采用所选权限，未发送消息',
  )
  check(samePath(realpathSync(session.cwd), realpathSync(cwd)), '项目路径已变化，未发送消息')
  if (requested !== 'danger-full-access') {
    check(policy.networkAccess === false, '当前配置允许网络访问，请核对权限')
  }
}
// Disable optional MCP and plugin tools. Their permissions are independent of
// the command execution sandbox.
async function threadConfig(call, cwd) {
  const { config } = await call('config/read', { includeLayers: false, cwd })
  return Object.fromEntries(
    ['mcp_servers', 'plugins'].map((k) => [
      k,
      Object.fromEntries(Object.keys(config[k] || {}).map((id) => [id, { enabled: false }])),
    ]),
  )
}
const checkModel = (session, model) =>
  check(
    !/claude|anthropic/i.test(session.model) && (!model || model === session.model),
    '模型未生效，请刷新模型列表',
  )
const turnInput = (prompt, images) => [
  { type: 'text', text: prompt, text_elements: [] },
  ...images.map((path) => ({ type: 'localImage', path })),
]

// Feed every notification of one turn. Returns the final answer once.
function turnReader({ threadId, turnId, delta, meter, usage = (u) => meter?.codexUsage(u) }) {
  const messages = new Map()
  let final = ''
  return ({ method, params: p }) => {
    if (!p || p.threadId !== threadId || (p.turnId && p.turnId !== turnId)) return
    if (method === 'item/started' || method === 'item/completed')
      meter?.tools?.codex(p.item, method === 'item/completed')
    if (method === 'item/completed' && p.item?.type === 'agentMessage') {
      messages.delete(p.item.id)
      if (p.item.phase === 'commentary') delta('')
      else final = p.item.text
    }
    if (method === 'item/agentMessage/delta') {
      const text = (messages.get(p.itemId) || '') + p.delta
      messages.set(p.itemId, text)
      delta(text)
    } else if (method === 'thread/tokenUsage/updated') usage(p.tokenUsage)
    else if (method === 'turn/completed' && p.turn.id === turnId) {
      if (p.turn.status !== 'completed')
        throw Object.assign(new Error('Codex 未完成回复，请检查额度、模型或权限'), {
          status: 502,
          detail: p.turn.error ? [p.turn.error.codexErrorInfo, p.turn.error.message] : undefined,
        })
      const answer =
        p.turn.items?.findLast((i) => i.type === 'agentMessage' && i.phase !== 'commentary')?.text || final
      check(answer?.trim(), 'Codex 没有返回最终答复')
      return answer.trim()
    }
  }
}

// A private App Server that keeps one unlisted thread open between messages.
// The thread lives in this process only: nothing is added to the user's Codex
// history, and closing the link forgets it.
export async function openCodex({ cwd, model, sandbox = 'read-only', signal }) {
  check(Object.hasOwn(policies, sandbox), '未知权限')
  signal?.throwIfAborted()
  const proc = spawn(...command('codex', ['app-server']), {
    windowsHide: true,
    cwd,
    env: cleanEnv('codex'),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  proc.stdin.on('error', () => {})
  const printed = tail(proc.stderr)
  const waiting = new Map()
  let alive = true,
    serial = 0,
    turn = null
  const lost = () => Object.assign(new Error('Codex 本地进程已退出，请重新发送'), { status: 502, kind: 'exited', detail: printed() || 'exited' })
  function end() {
    alive = false
    for (const { reject } of waiting.values()) reject(lost())
    waiting.clear()
    turn?.reject(lost())
  }
  const closed = new Promise((resolve) => {
    proc.once('error', resolve)
    proc.once('close', resolve)
  }).then(end)
  function close() {
    end()
    proc.stdin.end()
    proc.kill()
    setTimeout(() => {
      if (proc.exitCode === null && !proc.signalCode) proc.kill('SIGKILL')
    }, 1500).unref()
    return closed
  }
  const write = (msg) => proc.stdin.write(JSON.stringify(msg) + '\n')
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      if (!alive) return reject(lost())
      const id = ++serial
      waiting.set(id, { resolve, reject, method })
      write({ method, id, params })
    })
  createInterface({ input: proc.stdout }).on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    // An unattended turn cannot approve additional tool permissions.
    if (msg.method && msg.id != null)
      return write({ id: msg.id, error: { code: -32601, message: 'Interactive access unavailable' } })
    if (msg.id != null) {
      const request = waiting.get(msg.id)
      waiting.delete(msg.id)
      if (msg.error || !msg.result)
        request?.reject(
          Object.assign(new Error('Codex 无法完成 ' + request.method + '，请检查版本、权限或登录'), {
            status: 502,
            detail: msg.error?.message || 'no result',
          }),
        )
      else request?.resolve(msg.result)
      return
    }
    if (turn?.read) turn.feed(msg)
    else turn?.early.push(msg)
  })
  const abort = () => void close()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await call('initialize', {
      clientInfo: { name: 'ok_harness', title: 'OK Harness', version: pkg.version },
      capabilities: { experimentalApi: true },
    })
    write({ method: 'initialized', params: {} })
    const session = await call('thread/start', {
      ephemeral: true,
      cwd,
      approvalPolicy: 'never',
      sandbox,
      model: model || undefined,
      config: await threadConfig(call, cwd),
    })
    verifySandbox(session, sandbox, cwd)
    checkModel(session, model)
    const threadId = session.thread.id
    // Thread totals keep growing. Each message reports only its own share.
    let total = {}
    async function prompt({ text, images = [], effort, delta = () => {}, meter, active = () => {} }) {
      check(!turn, '上一轮仍在进行', 409)
      const base = total
      const usage = (u) => {
        if (!u?.total) return
        total = u.total
        meter?.codexUsage({
          ...u,
          total: Object.fromEntries(
            Object.entries(u.total).map(([k, n]) => [k, Number.isFinite(n) ? n - (base[k] || 0) : n]),
          ),
        })
      }
      meter?.start(session.model)
      let current
      const result = new Promise((resolve, reject) => {
        current = turn = { early: [], resolve, reject }
      })
      result.catch(() => {})
      try {
        const started = await call('turn/start', {
          threadId,
          input: turnInput(text, images),
          effort: effort || session.reasoningEffort || undefined,
        })
        current.id = started.turn.id
        current.read = turnReader({ threadId, turnId: current.id, delta, meter, usage })
        current.feed = (msg) => {
          active()
          try {
            const answer = current.read(msg)
            if (answer) current.resolve(answer)
          } catch (err) {
            current.reject(err)
          }
        }
        for (const msg of current.early.splice(0)) current.feed(msg)
        return await result
      } finally {
        if (turn === current) turn = null
      }
    }
    return {
      id: threadId,
      resumable: false,
      alive: () => alive,
      prompt,
      // Joins the running answer. Rejected by Codex once that turn has ended.
      async steer(text) {
        const id = turn?.id
        check(id, '当前没有正在进行的回复', 409)
        await call('turn/steer', { threadId, expectedTurnId: id, input: turnInput(text, []) })
      },
      async cancel() {
        if (turn?.id) await call('turn/interrupt', { threadId, turnId: turn.id })
        else await close()
      },
      close,
    }
  } catch (err) {
    void close()
    throw err
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}
export async function codexChat({
  cwd,
  prompt,
  model,
  effort,
  signal,
  delta,
  images = [],
  resume,
  resumeClient = 'cli',
  resumeTurn,
  sandbox = 'read-only',
  meter,
}) {
  check(!resume || resumeClient === 'cli', '桌面会话只能发送到原窗口', 409)
  check(Object.hasOwn(policies, sandbox), '未知权限')
  return appServer(
    async (call, next) => {
      const session = await call(resume ? 'thread/resume' : 'thread/start', {
        ...(resume ? { threadId: resume, excludeTurns: true } : { ephemeral: true }),
        cwd,
        approvalPolicy: 'never',
        sandbox,
        model: model || undefined,
        config: await threadConfig(call, cwd),
      })
      verifySandbox(session, sandbox, cwd)
      if (resume) {
        check(
          session.thread.id === resume && session.thread.source === resumeClient &&
            resumeClient === 'cli' &&
            !session.thread.parentThreadId && !session.thread.ephemeral && sandbox === 'read-only',
          '无法确认原 Codex 会话，未发送消息', 409,
        )
        if (resumeTurn) {
          const { data } = await call('thread/turns/list', {
            threadId: resume, limit: 1, itemsView: 'summary', deferImages: true, sortDirection: 'desc',
          })
          check(resumeTurn && data[0]?.id === resumeTurn &&
            ['completed', 'interrupted', 'failed'].includes(data[0].status),
            '原会话仍在运行或已有新消息，请同步后再发送', 409)
        }
      }
      checkModel(session, model)
      const threadId = session.thread.id
      meter?.start(session.model)
      const { turn } = await call('turn/start', {
        threadId, input: turnInput(prompt, images), ...(resume && model ? { model } : {}), effort: effort || undefined,
      })
      const read = turnReader({ threadId, turnId: turn.id, delta, meter })
      while (true) {
        const answer = read(await next())
        if (answer) return answer
      }
    },
    { signal, cwd, timeout: 20 * 60 * 1000 },
  )
}
