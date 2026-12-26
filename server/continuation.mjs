import { execFile, spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { sep } from 'node:path'
import { promisify } from 'node:util'
import { check, hash, line } from './store.mjs'
import { mirror, verifyProject } from './projects.mjs'
import { bridge, target } from './phone-bridge.mjs'
import { readQuotes, quotedRequest } from './quotes.mjs'
import { pathKey, samePath } from './windows.mjs'
import { command, cleanEnv } from './runtime.mjs'
import { claudeCode } from './claude-code.mjs'
import { codexChat } from './codex.mjs'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const sources = ['codex', 'antigravity', 'claude', 'dsh']

// No prompt in argv, no shell, inherited terminal or auto-approval. The transcript,
// not the child's stdout, is authoritative for both sides of the conversation.
async function printTurn(agent, args, cwd, prompt, signal, expected) {
  const child = spawn(...command(agent, args), {
    windowsHide: true,
    cwd,
    signal,
    env: cleanEnv(agent),
    stdio: ['pipe', expected ? 'pipe' : 'ignore', 'ignore'],
    killSignal: 'SIGKILL',
  })
  child.stdin.on('error', () => {})
  let confirmed = !expected
  if (expected) {
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      try {
        const packet = JSON.parse(line)
        if (packet.event === 'result')
          confirmed = packet.result?.conversation_id === expected && packet.result.status === 'SUCCESS'
      } catch {
        /* Ignore non-protocol diagnostics. */
      }
    })
  }
  const ok = await new Promise((resolve) => {
    child.on('error', () => resolve(false))
    child.once('close', (code) => resolve(code === 0))
    child.stdin.end(prompt)
  })
  check(ok && confirmed, '原会话请求未正常结束，请先核对原记录，未自动重发', 502)
}

async function idle(uuid, cwd) {
  const { stdout } = await promisify(execFile)(
    ...command('antigravity', ['conversations', 'list', '--limit', '0']),
    {
      windowsHide: true,
      cwd,
      env: cleanEnv('antigravity'),
      timeout: 8000,
      maxBuffer: 4e6,
    },
  )
  const row = stdout.split('\n').find((v) => v.startsWith(uuid + ' '))
  return !!row && /^\S+\s+[\d.]+\s*\w+\s+\d{4}-\d\d-\d\d\s+\d\d:\d\d\s+idle\s/.test(row)
}

export async function resumeCLI(
  { source, id, choice },
  native,
  cwd,
  prompt,
  codeMethod,
  { print = printTurn, codex = codexChat, claude = claudeCode, isIdle = idle } = {},
) {
  const signal = AbortSignal.timeout(600000)
  const invalid = '无法确认原会话，请刷新后再试'
  if (source === 'codex') {
    check(
      uuid.test(id) && !native?.running &&
        native?.client === 'cli',
      invalid, 409,
    )
    await codex({
      cwd,
      prompt,
      signal,
      model: choice?.model || native.model,
      effort: choice?.effort,
      sandbox: 'read-only',
      resume: id,
      resumeClient: native.client,
      resumeTurn: native.turn,
      delta: () => {},
    })
  } else if (source === 'claude') {
    check(
      codeMethod && uuid.test(native?.session) && (samePath(native.cwd, cwd) || pathKey(native.cwd).startsWith(pathKey(cwd) + sep)),
      invalid,
      409,
    )
    check(samePath(await realpath(native.cwd), native.cwd), '原会话目录已变化', 409)
    await claude({
      prompt,
      signal,
      model: choice?.model || 'default',
      effort: choice?.effort,
      options: {
        codeMethod,
        cwd: native.cwd,
        chat: true,
        sandbox: 'read-only',
        resume: native.session,
      },
    })
  } else if (source === 'antigravity') {
    check(
      native?.app === 'antigravity-cli' &&
        uuid.test(native.uuid) &&
        hash('agy:antigravity-cli:' + native.uuid) === id,
      invalid,
      409,
    )
    check(await isIdle(native.uuid, cwd), 'Antigravity 原会话正在运行或状态未知，请稍后重试', 409)
    await print(
      source,
      [
        '--conversation',
        native.uuid,
        ...(choice ? ['--model', [choice.model, choice.effort].filter(Boolean).join('-')] : []),
        '--mode',
        'plan',
        '--sandbox',
        '--disable-slash-commands',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
      ],
      cwd,
      JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
      signal,
      native.uuid,
    )
  } else {
    check(
      source === 'dsh' &&
        typeof native?.session === 'string' &&
        uuid.test(native.session.replace(/^session-/, '')) &&
        hash('dsh:' + native.session) === id,
      invalid,
      409,
    )
    await print(
      source,
      [
        'headless',
        '--session-id',
        native.session,
        '--permission-mode',
        'read-only',
        '--approval-policy',
        'never',
        '-',
      ],
      cwd,
      prompt,
      signal,
    )
  }
}

export function continuations(s, engine, follow, busy, { control = bridge, resume = resumeCLI, shared, sidecar } = {}) {
  function validateChoice(agent, model, effort, forWindow = false) {
    const selected = engine.select([agent], { [agent]: model }, forWindow)[agent]
    check(selected && selected === model, '请选择可用的模型')
    return { model, effort: engine.reasoning(agent, model, effort, forWindow) }
  }
  function describe(r) {
    const o = r.origin
    if (!o || r.kind !== 'chat' || r.sideOf) return
    const project = engine.project(r.project)
    const detached = !!(
      o.detached ||
      r.mixed ||
      (s.recent(r.id, 1)[0]?.seq || 0) !== o.through
    )
    const linked = !detached && !r.handoff && !o.archived && !!project?.path && !project.offline
    const followable = linked && !!o.id && !!follow && sources.includes(o.source)
    const desktopAgy = o.source === 'antigravity' && o.client !== 'cli'
    const channel = desktopAgy && r.useSidecar ? 'sidecar'
      : ['claude', 'dsh'].includes(o.source) || o.client === 'cli'
        ? 'cli'
        : shared && o.source === 'codex' ? 'appServer' : 'window'
    const available = followable && r.members[0] === (o.source === 'claude' ? 'claude-history' : o.source)
    const mode = available && !r.independent ? 'original' : 'independent'
    const tunable = channel !== 'sidecar' && ['codex', 'antigravity', 'claude'].includes(o.source)
    return {
      mode,
      available,
      followable,
      channel,
      sidecarAvailable: desktopAgy && (!!sidecar || !!r.useSidecar),
      canInterrupt: channel === 'appServer' && shared.owns(o.id),
      codex: channel === 'appServer' && mode === 'original' ? shared.status?.(o.id, project.path) : undefined,
      tunable,
      choice: tunable ? r.nativeChoice : undefined,
      detached,
      busy: busy.has(r.id),
      needsCode: o.source === 'claude' && !s.get('claude-method'),
    }
  }
  function choose(a) {
    return s.tx(() => {
      const r = s.room(a.id)
      const info = describe(r)
      check(
        info?.available &&
          !info.busy &&
          r.state === 'open' &&
          !r.active &&
          !r.queue.length &&
          a.through === r.origin.through &&
          a.expectedMember === r.members[0],
        '会话状态已变化，请刷新后重试',
        409,
      )
      check(['original', 'independent'].includes(a.mode))
      check(!info.codex || a.mode === 'original', '请先等待当前 Codex 任务完成或停止任务', 409)
      if (a.sidecar !== undefined) {
        check(info.sidecarAvailable && info.mode === 'original' && a.mode === 'original' &&
          typeof a.sidecar === 'boolean' && (!a.sidecar || sidecar) && !a.inherit && a.model === undefined,
          '当前会话无法切换 Sidecar', 409)
        if (a.sidecar) {
          r.useSidecar = true
          delete r.nativeChoice
        } else delete r.useSidecar
      }
      if (a.inherit === true) {
        check(a.mode === 'original' && info.tunable && a.model === undefined)
        delete r.nativeChoice
      }
      if (a.model !== undefined) {
        check(info.mode === 'original' && info.followable, '续写方式已变化，请重新选择', 409)
        const agent = r.origin.source === 'claude' ? 'claude-code' : r.members[0]
        const choice = validateChoice(agent, a.model, a.effort, a.mode === 'original' && info.channel !== 'cli')
        if (a.mode === 'original') {
          check(info.tunable && !info.needsCode, '当前原端不支持指定模型，请独立续写', 409)
          r.nativeChoice = choice
        } else {
          check(agent === r.members[0], '请切换接续成员')
          r.models[agent] = choice.model
          r.efforts ||= {}
          r.efforts[agent] = choice.effort
        }
      }
      r.independent = a.mode === 'independent'
      s.save(r)
      return { id: r.id }
    })
  }
  async function submit(a) {
    const { id, command } = a
    check(
      uuid.test(a.key) && ['send', 'stop', 'applyModel', 'inspectWindow'].includes(command) && !a.files?.length && !a.access,
      '原会话只接收文字和引用',
    )
    const receipt = 'original-action:' + hash(JSON.stringify([id, a.key]))
    const intent = hash(JSON.stringify([command, a.body, a.quotes, a.through, a.expectedMember,
      ...(a.channel === 'sidecar' ? ['sidecar'] : [])]))
    const old = s.get(receipt)
    if (old) {
      check(old.intent === intent && old.result, '已提交过该操作，请先核对原会话', 409)
      return old.result
    }
    function current() {
      const r = s.room(id)
      const info = describe(r)
      check(
        info?.mode === 'original' &&
          info.followable &&
          r.state === 'open' &&
          r.members[0] === a.expectedMember &&
          r.origin.through === a.through,
        '原会话已更新，请查看后再发送',
        409,
      )
      check(!info.needsCode, '请先在设置中启用 Claude Code 并确认计费方式', 403)
      return r
    }
    const r = current()
    const originalChannel = describe(r).channel
    const useSidecar = originalChannel === 'sidecar'
    check(useSidecar === (a.channel === 'sidecar'), '原会话发送方式已变化，请核对后再试', 409)
    if (useSidecar)
      check(sidecar && command === 'send' && !a.model && !a.effort && !r.nativeChoice,
        'Sidecar 仅支持发送文字和引用，请在客户端切换模型或停止任务', 409)
    const inspecting = command === 'inspectWindow'
    if (inspecting)
      check(originalChannel === 'window' && !a.body && !a.quotes?.length && process.platform === 'darwin',
        '只支持检查本机 Mac 原窗口', 409)
    if (command === 'applyModel')
      check(originalChannel === 'window' && r.nativeChoice, '请先选择原窗口的模型', 409)
    const project = engine.project(r.project)
    const text =
      command === 'send'
        ? quotedRequest({ body: line(a.body, 24000), quotes: readQuotes(s, r, a.quotes) })
        : ''
    const window = originalChannel === 'window'
    check(!busy.has(id) && (!window || !busy.has('native')), '正在处理其他操作，请稍候', 409)
    busy.add(id)
    if (window) busy.add('native')
    try {
      const cwd = await verifyProject(s, project)
      const snap = await follow(project, id, undefined, true, true)
      const live = engine.project(r.project)
      check(
        live?.path === project.path && (await verifyProject(s, live)) === cwd,
        '原项目已变化，请刷新',
        409,
      )
      const now = current()
      const origin = mirror(s, project, id)
      check(origin.id === r.origin.id && snap.through === a.through, '原项目或会话已变化，请刷新', 409)
      check(describe(now).channel === originalChannel, '原会话的发送方式已变，请核对后重新操作', 409)
      if (window || useSidecar)
        check(snap.native?.client !== 'cli' && snap.native?.app !== 'antigravity-cli', '请刷新 CLI 会话', 409)
      const dest = (window || useSidecar) && target(s, now, snap)
      if (dest && origin.source === 'codex' && command !== 'stop' && uuid.test(origin.id))
        dest.threadId = origin.id
      // A check carries no prompt or model, navigates nowhere and never reserves a send receipt.
      if (inspecting) {
        const outcome = await control({ ...dest, command })
        check(['running', 'ready'].includes(outcome), '未确认原窗口', 409)
        return { id, outcome }
      }
      if (command === 'stop') check((window || originalChannel === 'appServer') && snap.pending, '当前没有可以停止的原会话任务', 409)
      if (originalChannel === 'cli' || useSidecar) check(!snap.pending, '原会话仍在运行，请等本轮结束', 409)
      const at = Date.now()
      s.set(receipt, { at, intent })
      let outcome
      if (useSidecar) {
        await sidecar.send(s, dest.uuid, text)
        outcome = 'sent'
      } else if (originalChannel === 'appServer') {
        const choice = command === 'send' && describe(now).choice
        if (choice) validateChoice('codex', choice.model, choice.effort, true)
        const sent = await shared.submit({ threadId: origin.id, native: snap.native, cwd, text, choice, command })
        outcome = sent.outcome
        // The per-turn override has been consumed. Later changes in another
        // client should be visible here, including a different model/effort.
        if (choice) {
          const updated = s.room(id)
          delete updated.nativeChoice
          s.save(updated)
        }
      } else if (window) {
        const choice = command !== 'stop' && describe(now).choice
        if (choice) validateChoice(origin.source, choice.model, choice.effort, true)
        outcome = await control({ ...dest, command, text, ...(choice ? { choice } : {}) })
        if (command === 'applyModel') {
          check(outcome === 'ready', '原窗口未确认选中的模型和强度', 409)
          const result = { id, outcome }
          s.set(receipt, { at, intent, result })
          return result
        }
        check(
          command === 'stop' ? outcome === 'stopped' : ['sent', 'queued'].includes(outcome),
          '请核对原窗口，未自动重发',
          409,
        )
      } else {
        const choice = describe(now).choice
        if (choice) {
          const agent = origin.source === 'claude' ? 'claude-code' : origin.source
          validateChoice(agent, choice.model, choice.effort)
        }
        await resume({ ...origin, choice }, snap.native, cwd, text, s.get('claude-method'))
        outcome = 'submitted'
      }
      // Never create optimistic messages or retry a possibly successful send.
      const echo = await follow(project, id, undefined, true, true).catch(() => null)
      const echoed =
        !!echo &&
        echo.through > a.through &&
        s.read(id, a.through, 20).some((m) => m.author === 'me' && m.body.trim() === text)
      const result = { id, outcome, echoed }
      s.set(receipt, { at, intent, result })
      return result
    } finally {
      busy.delete(id)
      if (window) busy.delete('native')
    }
  }
  return { describe, choose, submit }
}
