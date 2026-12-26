import pkg from '../package.json' with { type: 'json' }
import { execFile, spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { cliGenerations } from './powertools.mjs'
import { check } from './store.mjs'
import { cleanEnv, command } from './runtime.mjs'
import { tail } from './failures.mjs'
import { describeCall, inProject, kindOf } from './permissions.mjs'
import { setTimeout as delay } from 'node:timers/promises'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const args = {
  antigravity: ['acp', '--sandbox', '--include-default-customizations=false'],
  dsh: ['--profile', 'acp'],
}
export const configValues = (opt) => (opt?.options || []).flatMap((o) => o.options || [o])
export const modelOption = (options) => options?.find((o) => o.category === 'model' || o.id === 'model')
export const thoughtOption = (options) =>
  options?.find((o) => o.category === 'thought_level' || ['reasoning_effort', 'thought_level'].includes(o.id))

// One Agent Client Protocol process with one session. `resume` reopens a
// session this app created earlier; everything else starts an empty one.
// With `sandbox: 'ask'` the member may ask to write or run something, and a
// turn's `approve` answers. In every other session such requests are refused.
export async function openAcp(id, { cwd, resume, mode: expectedMode, sandbox, signal, launch = command } = {}) {
  signal?.throwIfAborted()
  const asks = sandbox === 'ask'
  const env = cleanEnv(id)
  // Left alone, this CLI writes inside the project without asking. Read-only
  // makes it ask for each write, and a session keeps what it was opened with.
  if (id === 'dsh') env.DSH_PERMISSION_MODE = 'read-only'
  const p = spawn(...launch(id, args[id]), {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  p.stdin.on('error', () => {})
  const printed = tail(p.stderr)
  let alive = true
  let spawnError
  const closed = new Promise((resolve) => {
    p.once('error', (err) => {
      spawnError = err.code
      resolve()
    })
    p.once('close', () => resolve())
  }).then(() => {
    alive = false
  })
  const failed = closed.then(() => {
    throw Object.assign(new Error('成员进程已退出'), { kind: 'exited', detail: printed() || spawnError })
  })
  failed.catch(() => {})
  function close() {
    alive = false
    p.stdin.destroy()
    p.kill()
    setTimeout(() => {
      if (p.exitCode === null && !p.signalCode) p.kill('SIGKILL')
    }, 1500).unref()
    return closed
  }
  const abort = () => void close()
  signal?.addEventListener('abort', abort, { once: true })
  // When the process dies its pipe closes first, which only says "connection
  // closed". Wait briefly for the exit, which carries the printed reason. An
  // error the agent itself answered with has a code and is passed on at once.
  const wait = (promise) =>
    Promise.race([promise, failed]).catch(async (err) => {
      if (typeof err?.code !== 'number' && err?.kind !== 'exited') await Promise.race([failed, delay(500)])
      throw err
    })

  // Updates outside a turn (replayed history, a late chunk after cancel)
  // have no listener and are dropped.
  let turn = null
  const conn = new ClientSideConnection(
    () => ({
      requestPermission: async ({ toolCall, options }) => {
        const asked = turn
        const pick = (kind) => {
          const option = options?.find((x) => x.kind === kind)
          return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
        }
        if (!asked) return pick('reject_once')
        asked.active()
        if (asks && asked.approve && options?.some((x) => x.kind === 'allow_once')) {
          const request = describeCall(cwd, { ...asked.calls.get(toolCall?.toolCallId), ...toolCall })
          const decision = request.refused ? 'deny' : await asked.approve(request)
          if (request.refused) asked.meter?.tools?.note('已自动拒绝一项操作：' + request.refused)
          if (turn !== asked || decision === 'cancelled') return { outcome: { outcome: 'cancelled' } }
          asked.active()
          if (decision === 'allow') {
            asked.allowed.add(toolCall.toolCallId)
            return pick('allow_once')
          }
        }
        asked.refused++
        asked.meter?.tools?.denied(toolCall)
        return pick('reject_once')
      },
      sessionUpdate: async ({ update: u }) => {
        if (!turn) return
        turn.active()
        const { meter, delta } = turn
        if (u.sessionUpdate === 'tool_call' && turn.response.trim()) {
          meter?.tools?.note(turn.response)
          turn.response = ''
          delta('')
        }
        if (['tool_call', 'tool_call_update'].includes(u.sessionUpdate) && u.toolCallId) {
          const call = { ...turn.calls.get(u.toolCallId), ...u }
          if (['completed', 'failed'].includes(u.status)) turn.calls.delete(u.toolCallId)
          else turn.calls.set(u.toolCallId, call)
          const path = call.rawInput?.file_path
          if (
            id === 'dsh' && u.status === 'completed' && kindOf(call) === 'edit' &&
            !turn.allowed.has(u.toolCallId) && typeof path === 'string' && inProject(cwd, path)
          ) {
            turn.breach = path
            void close()
          }
        }
        meter?.tools?.acp(u)
        if (u.sessionUpdate === 'usage_update') meter?.report({ source: 'ACP', used: u.used, window: u.size })
        if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
          turn.response += u.content.text
          delta(turn.response)
        }
      },
    }),
    ndJsonStream(Writable.toWeb(p.stdin), Readable.toWeb(p.stdout)),
  )
  try {
    const info = await wait(
      conn.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'ok-harness', version: pkg.version },
      }),
    )
    const capabilities = info.agentCapabilities || {}
    const resumable = !!capabilities.sessionCapabilities?.resume
    if (resume) check(resumable, '该 Agent 不支持恢复会话', 409)
    const s = resume
      ? await wait(conn.resumeSession({ sessionId: resume, cwd, mcpServers: [] }))
      : await wait(conn.newSession({ cwd, mcpServers: [] }))
    const sessionId = resume || s.sessionId
    let config = s.configOptions
    // Reopening a session can put it back in its default mode. The mode is
    // part of the permission model, so it is applied every time.
    const wanted = asks ? /^default$/i : /^(plan|read-only)$/i
    const native = s.modes?.availableModes?.find((m) => wanted.test(m.id))?.id
    const mode = native || (id === 'dsh' ? env.DSH_PERMISSION_MODE : undefined)
    check(!asks || mode, '当前版本的客户端不支持逐项审批，请更新后重试', 409)
    check(!resume || mode === expectedMode, '恢复的会话权限不一致', 409)
    if (native) await wait(conn.setSessionMode({ sessionId, modeId: native }))
    signal?.throwIfAborted()
    let baseEffort = thoughtOption(config)?.currentValue
    const set = async (configId, value) =>
      (await wait(conn.setSessionConfigOption({ sessionId, configId, value }))).configOptions
    async function tune(model, effort) {
      const opt = modelOption(config)
      if (model && opt && opt.currentValue !== model) {
        config = await set(opt.id, model)
        check(modelOption(config)?.currentValue === model, '当前模型未生效，请刷新成员')
        baseEffort = thoughtOption(config)?.currentValue
      } else if (model && !opt) check(false, '当前 ACP 未提供模型选择')
      const thought = thoughtOption(config)
      if (effort)
        check(
          thought && configValues(thought).some((o) => o.value === effort),
          '该模型当前不支持所选推理强度，请刷新',
        )
      const wanted = effort || baseEffort
      if (thought && wanted && thought.currentValue !== wanted) {
        config = await set(thought.id, wanted)
        check(thoughtOption(config)?.currentValue === wanted, '推理强度未生效，请重新选择')
      }
    }
    async function prompt({
      text, images = [], model, effort, delta = () => {}, meter, active = () => {}, approve, once = false,
    }) {
      check(!turn, '上一轮仍在进行', 409)
      check(!images.length || capabilities.promptCapabilities?.image, '该 Agent 未启用图片能力，未发送消息')
      await tune(model, effort)
      meter?.start(model)
      const current = (turn = {
        response: '', refused: 0, delta, meter, active, approve, calls: new Map(), allowed: new Set(),
      })
      const spent = {}
      const send = async (content) => {
        const { usage, stopReason } = await wait(conn.prompt({ sessionId, prompt: content }))
        // The answer can arrive before the process is stopped.
        if (current.breach) throw Error('breach')
        if (usage) {
          const add = (key, n) => Number.isSafeInteger(n) && (spent[key] = (spent[key] || 0) + n)
          // Some agents count cached input apart. Everywhere else in the app,
          // and in Codex, the input total includes it.
          const cached = (usage.cachedReadTokens || 0) + (usage.cachedWriteTokens || 0)
          const apart = cached && usage.totalTokens === usage.inputTokens + usage.outputTokens + cached
          add('input', usage.inputTokens + (apart ? cached : 0))
          add('output', usage.outputTokens)
          add('cached', usage.cachedReadTokens)
          add('reasoning', usage.thoughtTokens)
          meter?.report({ source: 'ACP', ...spent })
        }
        return stopReason
      }
      try {
        const stop = await send([
          { type: 'text', text },
          ...images.map((f) => ({ type: 'image', data: f.data, mimeType: f.type })),
        ])
        // An agent that stops silently after a refused command gets one more
        // turn to finish with its read tools, or to say what is missing.
        if (stop !== 'cancelled' && !current.response.trim() && current.refused)
          await send([
            {
              type: 'text',
              text: asks
                ? '刚才的操作没有得到用户允许。不要重试，也不要换别的办法绕开。请说明已经完成了什么、还缺哪一步。'
                : '刚才的操作需要额外权限，已被拒绝：本轮不能运行命令或写入。请改用读取文件的工具继续，或根据已读到的内容直接回答，并说明哪些地方未能核实。',
            },
          ])
        // The CLI's own records lag behind while its process stays open, so they
        // describe this turn only when the session has no other.
        if (once && id === 'antigravity' && meter?.generations) meter.generations(await cliGenerations(sessionId))
        if (!current.response.trim() && meter?.tools?.read().tools?.some((t) => t.state === 'denied'))
          check(
            false,
            asks ? '有操作没有得到允许，成员没有再回复。' : '本轮工具需要额外权限，已拒绝。可附上所需文件或给出项目内相对路径。',
            403,
          )
        return current.response.trim()
      } catch (err) {
        check(!current.breach, '成员没有等待允许就改了 ' + current.breach + '，已停止。请检查这个文件。', 403)
        throw err
      } finally {
        turn = null
      }
    }
    return {
      id: sessionId,
      mode,
      resumable,
      alive: () => alive,
      config: () => config,
      set,
      prompt,
      cancel: () => conn.cancel({ sessionId }),
      close,
    }
  } catch (err) {
    void close()
    throw err
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

// Antigravity keeps every ACP session in the user's own conversation list.
// Remove the ones that served a single throwaway turn, by exact id only.
export function discardSession(id, sessionId) {
  if (id !== 'antigravity' || !uuid.test(sessionId || '')) return Promise.resolve()
  return new Promise((resolve) => {
    execFile(
      ...command(id, ['conversations', 'clean', '--yes', sessionId]),
      { env: cleanEnv(id), timeout: 10000, windowsHide: true },
      () => resolve(),
    ).stdin?.end()
  })
}
