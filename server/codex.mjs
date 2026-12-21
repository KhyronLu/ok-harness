import pkg from '../package.json' with { type: 'json' }
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { realpathSync } from 'node:fs'
import { check } from './store.mjs'
import { samePath } from './windows.mjs'
import { command, cleanEnv } from './runtime.mjs'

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
      // Disable optional MCP and plugin tools on this turn. Their
      // permissions are independent of the command execution sandbox.
      const { config } = await call('config/read', { includeLayers: false, cwd })
      const overrides = Object.fromEntries(
        ['mcp_servers', 'plugins'].map((k) => [
          k,
          Object.fromEntries(Object.keys(config[k] || {}).map((id) => [id, { enabled: false }])),
        ]),
      )
      const session = await call(resume ? 'thread/resume' : 'thread/start', {
        ...(resume ? { threadId: resume, excludeTurns: true } : { ephemeral: true }),
        cwd,
        approvalPolicy: 'never',
        sandbox,
        model: model || undefined,
        config: overrides,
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
      check(
        !/claude|anthropic/i.test(session.model) && (!model || model === session.model),
        '模型未生效，请刷新模型列表',
      )
      const threadId = session.thread.id
      meter?.start(session.model)
      const input = [
        { type: 'text', text: prompt, text_elements: [] },
        ...images.map((path) => ({ type: 'localImage', path })),
      ]
      const { turn } = await call('turn/start', {
        threadId, input, ...(resume && model ? { model } : {}), effort: effort || undefined,
      })
      const messages = new Map()
      let final = ''
      while (true) {
        const { method, params: p } = await next()
        if (!p || p.threadId !== threadId || (p.turnId && p.turnId !== turn.id)) continue
        if (method === 'item/started' || method === 'item/completed')
          meter?.tools?.codex(p.item, method === 'item/completed')
        if (method === 'item/completed' && p.item?.type === 'agentMessage') {
          messages.delete(p.item.id)
          if (p.item.phase === 'commentary') delta('')
        }
        if (method === 'item/agentMessage/delta') {
          const text = (messages.get(p.itemId) || '') + p.delta
          messages.set(p.itemId, text)
          delta(text)
        } else if (method === 'thread/tokenUsage/updated') {
          meter?.codexUsage(p.tokenUsage)
        } else if (
          method === 'item/completed' &&
          p.item.type === 'agentMessage' &&
          p.item.phase !== 'commentary'
        ) {
          final = p.item.text
        } else if (method === 'turn/completed' && p.turn.id === turn.id) {
          check(p.turn.status === 'completed', 'Codex 未完成回复，请检查额度、模型或权限', 502)
          const answer =
            p.turn.items?.findLast((i) => i.type === 'agentMessage' && i.phase !== 'commentary')?.text ||
            final
          check(answer?.trim(), 'Codex 没有返回最终答复')
          return answer.trim()
        }
      }
    },
    { signal, cwd, timeout: 20 * 60 * 1000 },
  )
}
