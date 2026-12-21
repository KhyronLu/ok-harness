import { windows, samePath, pathKey } from './windows.mjs'
import { projectDiscovery } from './discovery.mjs'
import { continuations } from './continuation.mjs'
import { phones } from './phone.mjs'
import { historyFollower, nativeSnapshot } from './follow.mjs'
import { installedClients, desktopNew, observedModels } from './desktop-new.mjs'
import { cachedCodexModels } from './codex-desktop.mjs'
import { antigravityModels, desktopActivity } from './desktop-history.mjs'
import { codexActivity } from './codex-history.mjs'
import { localMemory, memoryInstalled } from './memory.mjs'
import { powerInstalled } from './powertools.mjs'
import { routines } from './routines.mjs'
import { probeCode, codeId } from './claude-code.mjs'
import { estimate } from './usage.mjs'
import { dashboard } from './usage-dashboard.mjs'
import { preferences } from './usage-settings.mjs'
import { presentMessage } from './imported.mjs'
import { contextFor } from './context.mjs'
import { contextInspector } from './context-inspector.mjs'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { check, line, hash, uid, secret, stateOf } from './store.mjs'
import { collaboration } from './collaboration.mjs'
import { canCoordinate, engine } from './engine.mjs'
import * as orca from './orca.mjs'
import { probeDesktop, desktopAgent, openDesktop, isDesktop } from './grok.mjs'
import { geminiDesktop, geminiId } from './gemini.mjs'
import { officialLogin } from './official-login.mjs'
import {
  pickFolder,
  registerProject,
  rememberLocal,
  projectCatalog,
  cachedProjectIndex,
  protectedProject,
  projectKey,
  verifyProject,
  threads,
  importHistory,
  syncHistory,
} from './projects.mjs'
import { projectPreview } from './preview.mjs'
import { branches, switchBranch, worktreeChanges } from './branches.mjs'
import { prepareFiles, readFile } from './files.mjs'
import { tool } from './relay.mjs'
export function ticket(s) {
  const key = secret()
  s.set('pair:' + hash(key), { expires: Date.now() + 300000 })
  return key
}
export function proof(s, challenge) {
  const seed = s.tx(() => s.get('nonce') || s.set('nonce', secret()))
  return createHmac('sha256', seed).update(challenge).digest('hex')
}
export function web(
  s,
  dist,
  {
    load = orca.inventory,
    ask,
    shutdown,
    probe = !windows && load === orca.inventory ? probeDesktop : async () => null,
    sendDesktop,
    gemini = process.platform === 'darwin' && load === orca.inventory ? geminiDesktop(s) : null,
    accounts = load === orca.inventory ? officialLogin() : null,
    historyList = threads,
    scanHistory,
    readHistory,
    readSnapshot = load === orca.inventory ? nativeSnapshot : null,
    readActivity = (p, o, t) => (o.source === 'codex' ? codexActivity(p, o, t) : desktopActivity(p, o, t)),
    measurements,
    mobile,
    continuation,
    clients = process.platform === 'darwin' && load === orca.inventory ? installedClients() : [],
    clientOps,
    configureOrca,
    checkCode = probeCode,
    memory = localMemory(),
    inspectChanges = worktreeChanges,
  } = {},
) {
  let relayOnline = false,
    loading = true,
    epoch = uid()
  const follow = readSnapshot && historyFollower(s, readSnapshot)
  const changes = s.db.prepare('SELECT total_changes() AS n')
  const externalChanges = s.db.prepare('PRAGMA data_version')
  let inv = { online: false, projects: [], agents: [] }
  const discovery = projectDiscovery(s, () => inv, scanHistory)
  let projectRevision = 0
  // Sidebar searches may expand every project at once. Bound simultaneous
  // CLI processes and database reads across all windows.
  const waiting = []
  let listing = 0
  async function listProject(...args) {
    if (listing >= 3) await new Promise((resolve) => waiting.push(resolve))
    else listing++
    try {
      return await historyList(...args)
    } finally {
      if (waiting.length) waiting.shift()()
      else listing--
    }
  }
  function updateDesktop(status) {
    inv.desktop = status
    if (status?.bot) {
      const k = 'desktop:' + desktopAgent(status.bot).id
      if (!s.get(k)) s.set(k, { bot: status.bot })
      if (s.get('last-desktop') !== k) s.set('last-desktop', k)
    } else if (status) {
      const last = s.get('last-desktop')
      const previous = last ? s.get(last) : s.list('desktop:').at(-1)
      if (previous?.bot) inv.desktop = { ...status, previous: previous.bot }
    }
    epoch = uid()
  }
  // CLI login status is used only by the settings panel. A desktop
  // conversation should not start a CLI just to populate a hidden panel.
  let deferLogin = !windows && !!accounts
  const refresh = async (checkLogin = false) => {
    const nativeWindows = windows && load === orca.inventory
    if (nativeWindows) {
      // A closed client must not silently turn an existing desktop draft into a CLI send.
      for (const id of await installedClients()) if (!clients.includes(id)) clients.push(id)
      deferLogin = !!accounts && clients.length > 0
    }
    const [data, status, geminiState, loginState] = await Promise.all([
      nativeWindows ? load({ desktopClients: clients }) : load(), probe(), gemini?.availability(), deferLogin && !checkLogin ? inv.loginState : accounts?.list(),
    ])
    if (clients.includes('codex') && load === orca.inventory) {
      const a = data.agents.find((item) => item.id === 'codex')
      if (a && !a.models?.length) {
        a.models = cachedCodexModels()
        a.observed = true
      }
    }
    if (nativeWindows && clients.includes('antigravity')) {
      const a = data.agents.find((item) => item.id === 'antigravity')
      if (a) {
        a.models = observedModels([...(await antigravityModels()), ...s.rooms()], a.id)
        a.observed = true
      }
    }
    const defer = loading && process.platform === 'darwin' ? protectedProject : undefined
    inv = { ...data, gemini: !!gemini, geminiState, loginState, projects: await projectCatalog(s, data, defer) }
    updateDesktop(status)
    loading = false
    epoch = uid()
  }
  function inventory() {
    if (!clients.some((id) => inv.agents.some((a) => a.id === id && !a.models?.length))) return inv
    return { ...inv, agents: inv.agents.map((a) => {
      if (!clients.includes(a.id) || a.models?.length) return a
      return { ...a, observed: true, models: observedModels(s.rooms(),a.id) }
    }) }
  }
  const e = engine(s, inventory, ask, sendDesktop, inspectChanges, gemini)
  const phone = phones(s, dist, e, follow, mobile)
  const original = continuations(s, e, follow, phone.busy, continuation)
  const startClient = desktopNew(s, e, clients, clientOps)
  const jobs = collaboration(s, e)
  const usageApi = dashboard(s, measurements)
  const busy = new Set(),
    previews = new Map()
  function preview(r) {
    if (!r?.origin || r.usage || r.kind !== 'chat') return
    const key = JSON.stringify([
      r.origin.through,
      r.contextLimit,
      r.compaction,
      r.contextPins,
      r.models,
      r.members,
      preferences(s).chat,
    ])
    if (previews.get(r.id)?.key === key) return previews.get(r.id).stats
    const { text, stats: h } = contextFor(s, r, r.origin.through + 1, '', 180000, r.models[r.members[0]])
    const stats = {
      seq: r.origin.through,
      preview: true,
      via:
        {
          codex: 'Codex',
          claude: r.origin.client === 'cli' ? 'Claude Code' : 'Claude Desktop',
          antigravity: 'Antigravity',
          orca: 'Orca',
          dsh: 'DeepSeek',
          workbuddy: 'WorkBuddy',
        }[r.origin.source] + ' 历史',
      used: estimate(text),
      estimatedUsed: true,
      history: { total: h.total, partial: h.partial, included: h.included },
    }
    previews.set(r.id, { key, stats })
    return stats
  }
  async function exclusive(key, fn) {
    check(!busy.has(key), '请等待上次操作完成', 409)
    busy.add(key)
    try {
      return await fn()
    } finally {
      busy.delete(key)
    }
  }
  async function taskAction(op, a) {
    if (op === 'task') {
      const r = s.room(a.id)
      const data = { title: a.title, spec: a.spec, target: a.target, meetingId: r.id }
      if (a.draft) {
        check(
          r.plan?.some((d) => d.id === a.draft) && !s.list('task:').some((t) => t.draft === a.draft),
          '草案已转为任务或已更新',
        )
        data.draft = a.draft
      }
      if (a.kind === 'relay') return tool(s, 'host', 'relay_create_task', { ...data, key: a.key })
      if (a.kind === 'note')
        return s.once('me', 'note', a.key, () => s.makeTask({ ...data, target: 'me', kind: 'note' }))
      check(
        a.kind === 'orca' && (orca.base.includes(a.target) || a.target === 'workbuddy') && a.confirm === true,
      )
      check(
        e.project(r.project)?.branch && e.roster().some((m) => m.id === a.target && m.native),
        '需要 Git 项目和可用的 Orca 成员',
      )
      return exclusive('create:' + r.id, async () => {
        let created = false
        const model = e.select([a.target], a.model ? { [a.target]: a.model } : r.models)[a.target]
        const effort = e.reasoning(a.target, model, a.effort ?? r.efforts?.[a.target])
        const t = s.once('me', 'orca', line(a.key), () => {
          created = true
          return s.saveTask({ ...s.makeTask({ ...data, kind: 'orca' }), model, effort })
        })
        return created ? jobs.prepare(r, t, a.question) : s.task(t.id)
      })
    }
    return exclusive('task:' + a.taskId, async () => {
      const t = s.task(a.taskId)
      if (op === 'toggle') {
        check(t.kind === 'note')
        return s.saveTask({ ...t, state: t.state === 'completed' ? 'pending' : 'completed' })
      }
      check(t.kind === 'orca')
      const run = s.get('run:' + t.meetingId)
      if (op === 'decide') {
        check(t.state === 'gate')
        await orca.resolveGate(run, t, a.resolution)
        return s.saveTask({ ...t, state: 'ready' })
      }
      if (op === 'dispatch') {
        check(a.confirm === true, '请确认派发')
        return jobs.start(t, a.method || 'worker')
      }
      if (op === 'stopWorker') {
        check(a.confirm === true)
        return jobs.stop(t)
      }
      check(op === 'report')
      return jobs.observe(t.id)
    })
  }
  function idleAt(p) {
    const rooms = s.rooms().filter((r) => samePath(e.project(r.project)?.path, p.path))
    if (
      rooms.some(
        (r) =>
          r.active ||
          r.queue.length ||
          r.next ||
          s.get('orca-pending:' + r.id) ||
          s.get('grok-pending:' + r.id) ||
          ['running', 'summarizing'].includes(jobs.group(r.batch)?.state) ||
          phone.busy.has(r.id) ||
          busy.has('coordinate:' + r.id),
      )
    )
      return false
    return !s
      .list('task:')
      .some(
        (t) =>
          t.kind === 'orca' &&
          rooms.some((r) => r.id === t.meetingId) &&
          ['creating', 'starting', 'dispatched', 'blocked', 'gate', 'ready'].includes(t.state),
      )
  }
  const tasks = routines(s, e, usageApi, {
    ready: () =>
      !loading && !busy.has('orcaMode') && !jobs.busy.size && ![...busy].some((b) => b.startsWith('switch:')),
  })
  let pendingApi = 0
  const modeLocked = process.env.OKH_ORCA === 'off' || !configureOrca
  async function api(op, a, session, local) {
    if (windows && (op === 'phone' || op === 'desktop' || op === 'gemini'))
      check(false, '此连接目前只支持 macOS', 403)
    if (op === 'phone') {
      check(local, '手机授权仅限本机', 403)
      return phone.admin(a)
    }
    if (op === 'context') {
      check(local, '上下文管理仅限本机窗口', 403)
      return !a.action || a.action === 'read'
        ? contextInspector(s, e, a)
        : s.tx(() => contextInspector(s, e, a))
    }
    if (op === 'plugins') {
      check(local, '插件仅限本机窗口', 403)
      const [basic, power] = await Promise.all([
        memoryInstalled(measurements?.root),
        powerInstalled(measurements?.root),
      ])
      return { basic, power }
    }
    if (op === 'routines') {
      check(local, '自动化仅限本机窗口', 403)
      return exclusive('routines', () => tasks.change(a))
    }
    if (op === 'memory') {
      check(local, '本地记忆仅限已配对的本机窗口', 403)
      return exclusive('memory', () => memory.call(a, session))
    }
    if (op === 'claudeCode') {
      check(local, '仅能在本机设置 Claude Code', 403)
      return exclusive('claudeCode', async () => {
        if (a.action === 'inspect') return checkCode()
        check(['on', 'off'].includes(a.action), '请选择 Claude Code 连接方式')
        const current = a.action === 'on' ? await checkCode() : { state: 'off' }
        if (a.action === 'on') {
          check(
            current?.state === 'ready' && a.method && current.method === a.method,
            '登录方式已变化，请重新检测后启用',
            409,
          )
        }
        check(
          !s
            .rooms()
            .some((r) => (r.members.includes(codeId) && (r.active || r.queue.length || r.next || r.phase)) ||
              (r.origin?.source === 'claude' && phone.busy.has(r.id))),
          '请先等待 Claude Code 本轮回复结束或停止',
          409,
        )
        s.tx(() => {
          s.set('claude-method', current.method || null)
          s.set('claude-quota', null)
          s.set('claude-epoch', uid())
        })
        epoch = uid()
        return current
      })
    }
    if (op === 'orcaMode') {
      check(local && !modeLocked && typeof a.disabled === 'boolean', '当前启动方式不允许更改 Orca 连接', 403)
      check(
        !loading &&
          !busy.size &&
          !pendingApi &&
          !jobs.busy.size &&
          !e.running.size &&
          !s
            .rooms()
            .some((r) => r.summarizing || r.active || r.queue.length || s.get('orca-pending:' + r.id)) &&
          !s
            .list('task:')
            .some(
              (t) => t.kind === 'orca' && ['starting', 'creating', 'dispatched', 'blocked'].includes(t.state),
            ),
        '有操作尚未结束，请稍后再切换连接',
        409,
      )
      return exclusive('orcaMode', async () => {
        const old = inv
        try {
          configureOrca(a.disabled)
          await refresh()
          s.set('disable-orca', a.disabled)
          return { disabled: a.disabled }
        } catch (error) {
          configureOrca(!!old.orcaDisabled)
          inv = old
          throw error
        }
      })
    }
    if (['usageDashboard', 'usageQuotas', 'usageRate', 'usagePreferences'].includes(op)) {
      check(local, '用量中心仅限本机查看', 403)
      return usageApi(op, a)
    }
    if (op === 'branches' || op === 'switchBranch') {
      check(local, 'Git 分支仅在本机管理', 403)
      const p = e.project(a.project)
      check(p?.path, '请刷新本机项目')
      if (op === 'branches') return branches(s, p)
      return exclusive('switch:' + pathKey(p.path), async () => {
        const result = await switchBranch(s, p, a, () => idleAt(p))
        for (const item of inv.projects)
          if (samePath(item.path, p.path)) {
            item.branchVersion = uid()
            if (!item.localOnly && item.branch) item.branch = result.current
          }
        s.tx(() => {
          for (const room of s.rooms()) {
            if (!samePath(e.project(room.project)?.path, p.path)) continue
            // An existing Orca run/session may have been created against
            // the old base. Never silently resume it on a different branch.
            if (s.get('run:' + room.id)) s.set('run:' + room.id, null)
            if (room.kind === 'chat' && Object.keys(room.sessions).length) {
              room.previousSessions = [...(room.previousSessions || []), ...Object.values(room.sessions)]
              room.sessions = {}
              delete room.switchFrom
              if (room.handoff) delete room.handoff.original
              room.returnContext = true
              s.set('room:' + room.id, room)
            }
          }
        })
        epoch = uid()
        return result
      })
    }
    if (
      [
        'create',
        'post',
        'original',
        'resume',
        'round',
        'dispatch',
        'collaborate',
        'coordinate',
        'teamRun',
        'teamTask',
        'task',
        'decide',
      ].includes(op)
    ) {
      const roomId = op === 'create' ? null : a.id || (a.taskId && s.get('task:' + a.taskId)?.meetingId)
      const p = e.project(op === 'create' ? a.project : roomId && s.get('room:' + roomId)?.project)
      check(!p?.path || !busy.has('switch:' + pathKey(p.path)), '此项目正在切换 Git 分支，请稍后重试', 409)
    }
    if (op === 'desktopNew') {
      check(local && clients.includes(a.source), '请在本机安装并登录对应客户端', 403)
      const p = e.project(a.project)
      const lock = p?.path ? 'switch:' + pathKey(p.path) : 'desktopNew'
      return exclusive(lock, async () => {
        check(!phone.busy.has('native'), '原窗口正在操作，请稍后再试', 409)
        phone.busy.add('native')
        try {
          return await startClient(a)
        } finally {
          phone.busy.delete('native')
        }
      })
    }
    if (op === 'officialLogin') {
      check(local && accounts, '仅限本机登录', 403)
      return exclusive('officialLogin', async () => {
        await accounts.login(a.provider, a.reauthorize === true)
        await refresh(true)
        return { ok: true }
      })
    }
    if (op === 'gemini') {
      check(local && gemini, 'Gemini 仅限本机 Mac', 403)
      return exclusive('gemini', () => gemini.connect(a))
    }
    if (op === 'desktop') {
      check(local, '仅限本机', 403)
      return exclusive('desktop', async () => {
        check(!s.rooms().some((r) => isDesktop(r.active)), '请等待 Grok Bot 完成当前发言')
        if (a.open === 'access') {
          const result = await probe('access')
          if (result?.code === 'access') await openDesktop('access')
          updateDesktop(result)
          return {}
        }
        if (a.open === 'bot') await openDesktop('bot')
        if (a.back) check(inv.desktop?.code === 'preview', '请重新检测 Grok Bot', 409)
        const mode = a.back ? 'returnToChat' : a.list ? 'list' : a.target ? 'select' : 'connect'
        const params = mode === 'select' ? { bot: inv.desktop?.bot, target: line(a.target, 120) } : {}
        const result = await probe(mode, params)
        check(result, '未检测到桌面连接')
        const { names, ...status } = result
        if (mode === 'select' && status.code !== 'ready') check(false, status.message, 409)
        updateDesktop(status)
        return { names }
      })
    }
    if (!local && ['create', 'post', 'resume', 'round', 'invite'].includes(op))
      check(
        ![...(a.members || []), a.member, ...((a.id && s.get('room:' + a.id)?.members) || [])].some(
          isDesktop,
        ),
        '桌面 Bot 只能从本机操作',
        403,
      )
    if (op === 'file') return readFile(s, a.id, a.fileId)
    if (op === 'preview') {
      check(local, '项目文件只允许本机预览', 403)
      return projectPreview(s, e.project(s.room(a.id).project), a)
    }
    if (op === 'folder') {
      check(local, '仅限本机', 403)
      return exclusive('pick', pickFolder)
    }
    if (op === 'projectSync') {
      check(local, '同步项目仅限本机', 403)
      check(!loading, '请等待本机项目加载完成')
      if (a.action === 'skip') {
        s.set('project-sync-seen', true)
        return { ok: true }
      }
      if (a.action === 'preview')
        return exclusive('discovery:' + session, () => discovery.preview(session, a.archives === true))
      check(a.action === 'apply')
      return exclusive('register', async () => {
        const result = await discovery.apply(session, a.keys, a.save === true)
        epoch = uid()
        projectRevision++
        return result
      })
    }
    if (op === 'projectAdd') {
      check(local, '仅限本机', 403)
      return exclusive('register', async () => {
        check(!loading, '请等待本机项目加载完成')
        const standalone = !inv.online || a.localOnly === true
        const path = await registerProject(a, standalone ? null : orca.orca)
        if (standalone) {
          const existing = inv.projects.find((p) => samePath(p.path, path))
          if (existing) {
            check(existing.localOnly, '此目录已由 Orca 管理，可在对话中选择直连权限')
            await verifyProject(s, existing)
            return existing
          }
          const p = await rememberLocal(s, path)
          inv.projects = [...inv.projects, p]
          epoch = uid()
          return p
        }
        inv.projects = await projectCatalog(s, { online: true, projects: await orca.projectList() })
        epoch = uid()
        const p = inv.projects.find((p) => samePath(p.path, path))
        check(p, '已添加到 Orca，请稍后刷新项目列表')
        return p
      })
    }
    if (op === 'historyActivity') {
      check(local, '仅限本机', 403)
      const r = s.room(a.id)
      const project = e.project(r.project)
      check(
        ['codex', 'antigravity', 'claude'].includes(r.origin?.source) &&
          r.origin.id &&
          project?.path &&
          Number.isSafeInteger(a.seq) &&
          a.seq > 0 &&
          a.seq <= r.origin.through,
        '仅可读取本项目已导入的历史',
        403,
      )
      if (project.localOnly) await verifyProject(s, project)
      const target = s.db.prepare('SELECT author,body,at FROM msgs WHERE room=? AND seq=?').get(r.id, a.seq)
      check(target, '原消息不在此对话中', 404)
      return exclusive('activity:' + r.id + ':' + a.seq, () => readActivity(project, r.origin, target))
    }
    if (op === 'continuation' || op === 'original') {
      check(local, '原会话操作仅限本机', 403)
      return op === 'continuation' ? original.choose(a) : original.submit(a)
    }
    if (op === 'followHistory') {
      check(local && follow, '仅限本机', 403)
      const r = s.room(a.id)
      const project = e.project(r.project)
      if (project?.localOnly) await verifyProject(s, project)
      return follow(project, r.id, a.version)
    }
    if (op === 'syncHistory') {
      check(local, '仅限本机', 403)
      const r = s.room(a.id)
      if (e.project(r.project)?.localOnly) await verifyProject(s, e.project(r.project))
      return exclusive('sync:' + r.id, () => syncHistory(s, e.project(r.project), r.id, readHistory))
    }
    if (op === 'projectThreads' || op === 'importHistory') {
      check(local, '导入本机历史仅限本机使用', 403)
      const p = e.project(a.project)
      check(p?.path, '请刷新项目列表')
      const indexOnly = op === 'projectThreads' && process.platform === 'darwin' && cachedProjectIndex(s, p)
      if (!indexOnly && (p.localOnly || a.bulk === true)) await verifyProject(s, p)
      check(!(op === 'importHistory' && p.localOnly && a.source === 'orca'), '此项目未连接 Orca')
      if (op === 'projectThreads') return listProject(p, a.cursor, a.archived === true, a.recent === true)
      return exclusive('import:' + a.source + ':' + a.thread, async () => {
        if (a.preserve) {
          const r = s.room(a.preserve)
          const mode = original.describe(r)
          check(
            !a.bulk && mode?.followable && !mode.busy && r.project === p.id &&
              r.origin.source === a.source && r.origin.id === a.thread &&
              r.origin.through === a.through,
            '会话状态已变化，请重新检查',
            409,
          )
          phone.busy.add(r.id)
          try {
            return await importHistory(
              s, p, a.source, a.thread, readHistory, false,
              inv.agents.find((x) => x.id === a.source),
              { id: r.id, through: a.through },
            )
          } finally {
            phone.busy.delete(r.id)
          }
        }
        if (a.bulk === true && a.source !== 'orca') {
          const old = s
            .rooms()
            .find(
              (r) =>
                !r.origin?.detached &&
                r.origin?.id === a.thread &&
                r.origin.source === a.source &&
                samePath(e.project(r.project)?.path, p.path),
            )
          if (old) {
            if (
              old.active ||
              old.queue.length ||
              Object.keys(old.sessions).length ||
              (s.recent(old.id, 1)[0]?.seq || 0) !== old.origin.through ||
              old.origin.archived !== !!a.archived
            )
              return { id: old.id, preserved: true }
            if (old.project !== p.id) await verifyProject(s, e.project(old.project))
            await exclusive('sync:' + old.id, () =>
              syncHistory(s, e.project(old.project), old.id, readHistory),
            )
            return { id: old.id }
          }
        }
        return importHistory(
          s,
          p,
          a.source,
          a.thread,
          readHistory,
          a.archived === true,
          inv.agents.find((x) => x.id === a.source),
        )
      })
    }
    if (op === 'logout') {
      s.set('auth:' + session, null)
      return {}
    }
    if (op === 'refresh') {
      if (a.loginOnly) {
        check(local && accounts, '仅限本机登录', 403)
        inv.loginState = await accounts.list()
        epoch = uid()
      } else await refresh(local && a.checkLogin === true)
      return {}
    }
    if (op === 'workerOpen') {
      const task = s.task(a.taskId)
      check(task.kind === 'orca' && task.workspace)
      await orca.orca('worktree', 'activate', '--worktree', 'id:' + task.workspace)
      return {}
    }
    if (op === 'open') {
      check(e.project(a.id) && !e.project(a.id).localOnly, '此项目仅在本机管理')
      await orca.orca('worktree', 'activate', '--worktree', 'id:' + a.id)
      return {}
    }
    if (op === 'launch') {
      await orca.orca('open')
      await refresh()
      return {}
    }
    if (op === 'limit') {
      check(Number.isInteger(a.limit) && a.limit > 0 && a.limit <= 20)
      return s.set('limit', a.limit)
    }
    if (op === 'persona') {
      const provider = a.provider
      check(orca.base.includes(provider) || provider === 'workbuddy')
      const name = line(a.name, 28)
      check(
        !/[\s@]/.test(name) &&
          !e.roster().some((x) => x.name.toLowerCase() === name.toLowerCase() && x.id !== a.id),
        '名称重复或包含空格',
      )
      const id = a.id || 'local:' + uid()
      if (a.id) check(s.get('persona:' + id)?.persona)
      const model = e.select([provider], { [provider]: a.model })[provider]
      return s.set('persona:' + id, {
        id,
        persona: true,
        name,
        role: line(a.role, 1200),
        memory: String(a.memory || '').slice(0, 3000),
        provider,
        model,
        effort: e.reasoning(provider, model, a.effort),
      })
    }
    if (op === 'teamCheck' || (op === 'teamRun' && a.access === 'workspace-write')) {
      check(local, '请在本机让团队开工', 403)
      const r = s.room(a.id)
      const p = e.project(r.project)
      check(r.group && p?.path, '请先给群聊关联一个本机项目')
      const binding = projectKey(s, p)
      const changed = '关联项目已变化，请重新打开分工并确认项目'
      check(a.project === r.project && (op === 'teamCheck' || a.projectKey === binding), changed, 409)
      const state = await inspectChanges(await verifyProject(s, p))
      // Both filesystem operations yield to other clients. Recheck the room
      // and catalog before accepting the result or entering the engine.
      check(s.room(a.id).project === r.project && projectKey(s, e.project(r.project)) === binding, changed, 409)
      check(!busy.has('switch:' + pathKey(p.path)), '此项目正在切换 Git 分支，请稍后重试', 409)
      if (op === 'teamCheck') return { ...state, projectKey: binding }
      check(state.git || a.allowDirty === true, '这个项目不是 Git 仓库，改动无法用 git 检查或撤销。请确认后再开工', 409)
      check(
        !state.count || a.allowDirty === true,
        '项目里已有 ' + state.count + ' 处未提交的改动，团队的修改会和它们混在一起。请先提交或暂存，或确认后再开工',
        409,
      )
      a.baseline = state.count
    }
    if (op === 'collaborate') return jobs.batch(a)
    if (op === 'coordinate')
      return exclusive('coordinate:' + a.id, () => e.coordinate(a.id, a.mode, a.leader))
    if (op === 'thread')
      return tool(s, 'host', 'relay_post_message', { thread: a.taskId, body: a.body, key: a.key })
    if (['task', 'dispatch', 'toggle', 'decide', 'report', 'stopWorker'].includes(op))
      return taskAction(op, a)
    if (op === 'state') {
      // SQLite data_version observes the relay connection, total_changes observes our own.
      const revision = [
        epoch,
        changes.get().n,
        externalChanges.get().data_version,
        relayOnline,
        a.id,
        phone.busy.has(a.id),
        e.partials.get(a.id)?.length,
        e.activities.get(a.id)?.revision,
        e.meters.get(a.id)?.durationMs,
        e.meters.get(a.id)?.tools?.length,
        e.meters.get(a.id)?.tools?.at(-1)?.state,
      ].join(':')
      if (a.revision === revision) return { unchanged: true }
      const rooms = s.rooms()
      const r = a.id ? rooms.find((r) => r.id === a.id) : null
      const mode = local && r ? original.describe(r) : undefined
      const selected = r
        ? {
            ...r,
            continuation: mode,
            followable: !!mode?.followable,
            status: stateOf(r),
            usage: r.usage || preview(r),
            collaboration: r.batch ? jobs.group(r.batch) : undefined,
            checkingOrca: Boolean(s.get('orca-pending:' + r.id)),
            checkingDesktop: Boolean(s.get('grok-pending:' + r.id) || s.get('gemini-pending:' + r.id)),
            geminiTitle: local && r.members.includes(geminiId) ? s.get('gemini-link:' + r.id)?.title : undefined,
            partial: e.partials.get(r.id),
            liveUsage: e.meters.get(r.id),
            liveActivity: local && r.active ? e.activities.get(r.id)?.members : undefined,
            failedTools:
              local && r.failedTools
                ? { ...r.failedTools, activity: s.get('failed-activity:' + r.id) }
                : r.failedTools,
            messages: s.read(r.id, a.since || 0, 2000).map((m) => {
              if (local && m.hasActivity) m.activity = s.get('activity:' + m.seq)
              return presentMessage(r, m)
            }),
            tasks: s
              .list('task:')
              .filter((t) => t.meetingId === r.id)
              .map((t) => (t.kind === 'relay' ? { ...t, thread: s.read(t.id) } : t)),
          }
        : null
      return {
        reminders: local ? tasks.unread() : 0,
        codeEnabled: local && !!s.get('claude-method'),
        usageCaps: preferences(s),
        online: inv.online,
        orcaDisabled: inv.orcaDisabled,
        orcaInstalled: inv.orcaInstalled,
        canChangeOrca: local && !modeLocked,
        loading,
        relayOnline,
        revision: selected?.messages.length === 2000 ? null : revision,
        local,
        projects: inv.projects.map((p) =>
          process.platform === 'darwin' && protectedProject(p.path) ? { ...p, deferGit: true } : p,
        ),
        windows,
        suggestProjectSync: local && !s.get('project-sync-seen'),
        projectRevision,
        desktop: local ? inv.desktop : null,
        gemini: local && !!gemini,
        geminiState: local ? inv.geminiState : undefined,
        loginState: local ? inv.loginState : undefined,
        loginDeferred: local && deferLogin && !inv.loginState,
        agents: e
          .roster()
          .map((a) => ({
            ...a,
            ...(local && clients.includes(a.id) ? { client: true, clientOnly: !!a.disabled } : {}),
            canCoordinate: canCoordinate(a),
            ...(!local && (a.desktop || a.id === codeId) ? { disabled: true } : {}),
          })),
        limit: s.get('limit') || 6,
        rooms: rooms.map(
          ({
            id,
            topic,
            kind,
            group,
            sideOf,
            pin,
            updated,
            state,
            members,
            project,
            origin,
            sessions,
            previousSessions,
            handoff,
          }) => ({
            previousSessions,
            sideOf,
            group,
            id,
            project,
            origin,
            session: kind === 'chat' ? sessions[handoff?.from || members[0]] : undefined,
            topic,
            kind,
            pin,
            updated,
            state,
            members,
          }),
        ),
        selected,
        externalTasks: s
          .list('task:')
          .filter((t) => !t.meetingId && t.kind === 'relay')
          .map((t) => ({ ...t, thread: s.read(t.id) })),
      }
    }
    const files = ['create', 'post'].includes(op) && a.files ? await prepareFiles(a.files) : []
    if (a.id && ['post', 'model', 'handoff', 'undoHandoff', 'resume', 'round', 'pause'].includes(op))
      check(!phone.busy.has(a.id), '正在向原会话发送，请稍候', 409)
    if (op === 'post') {
      const mode = original.describe(s.room(a.id))
      check(!mode?.followable || mode.mode !== 'original', '请先切换到独立续写，或刷新后发到原会话', 409)
      if (mode && a.continuation)
        check(mode.mode === a.continuation, '续写模式已变更，请重新确认发送目标', 409)
    }
    if (op === 'model' && a.id) {
      const mode = original.describe(s.room(a.id))
      check(!mode?.followable || mode.mode !== 'original', '请为当前续写方式选择模型', 409)
    }
    return e.action(op, a, { local, files })
  }
  const server = createServer(async (req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-src https: http:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const json = (status, v) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    try {
      const host = req.headers.host,
        port = server.address().port
      const local = ['127.0.0.1:' + port, 'localhost:' + port].includes(host)
      const remote =
        process.env.OKH_TAIL_HOST && host === process.env.OKH_TAIL_HOST && /^[a-z0-9.-]+\.ts\.net$/.test(host)
      check(local || remote, '非受信主机', 403)
      check(
        !req.headers.origin || req.headers.origin === (remote ? 'https://' : 'http://') + host,
        '跨站请求',
        403,
      )
      const url = req.url
      if (req.method === 'GET') {
        if (local && /^\/health\/[a-zA-Z0-9_-]{43}$/.test(url))
          return json(200, { proof: proof(s, url.slice(8)) })
        check(url === '/' || /^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(url), '未找到', 404)
        const data = readFileSync(join(dist, url === '/' ? 'index.html' : url))
        res.writeHead(200, {
          'Content-Type':
            url === '/' ? 'text/html; charset=utf-8' : url.endsWith('js') ? 'text/javascript' : 'text/css',
        })
        res.end(data)
        return
      }
      check(
        req.method === 'POST' &&
          url.startsWith('/api/') &&
          req.headers['content-type'] === 'application/json' &&
          req.headers['x-okh'] === '1',
        '不支持此请求',
        403,
      )
      const op = url.slice(5),
        cookie = remote ? '__Host-okh' : 'okh'
      const session = hash(
        req.headers.cookie
          ?.split(/; */)
          .find((x) => x.startsWith(cookie + '='))
          ?.slice(cookie.length + 1) || '',
      )
      const uploads = ['post', 'create'].includes(op)
      if (uploads) check(s.get('auth:' + session)?.expires > Date.now(), '请配对本机', 401)
      let size = 0,
        buf = []
      for await (const chunk of req) {
        size += chunk.length
        check(
          size <= (uploads ? 17 * 1024 * 1024 : 200000),
          uploads ? '附件合计不能超过 12 MB' : '数据太长',
          413,
        )
        buf.push(chunk)
      }
      const a = JSON.parse(Buffer.concat(buf))
      if (op === 'shutdown') {
        check(local && shutdown && s.get('stop:' + hash(line(a.token))) > Date.now(), '未授权', 403)
        s.db.prepare('DELETE FROM records WHERE k=?').run('stop:' + hash(a.token))
        check(
          !busy.size &&
            !jobs.busy.size &&
            !phone.busy.size &&
            !tasks.busy() &&
            !e.running.size &&
            !s.rooms().some((r) => r.summarizing),
          '仍有请求在运行',
          409,
        )
        res.once('finish', shutdown)
        return json(200, { ok: true })
      }
      if (op === 'pair') {
        const key = 'pair:' + hash(line(a.token))
        s.tx(() => {
          check(s.get(key)?.expires > Date.now(), '配对码无效或已过期', 401)
          s.db.prepare('DELETE FROM records WHERE k=?').run(key)
        })
        const session = secret()
        s.set('auth:' + hash(session), { expires: Date.now() + 2592000000 })
        res.setHeader(
          'Set-Cookie',
          cookie +
            '=' +
            session +
            '; HttpOnly; Path=/; Max-Age=2592000; SameSite=Strict' +
            (remote ? '; Secure' : ''),
        )
        return json(200, { ok: true })
      }
      check(s.get('auth:' + session)?.expires > Date.now(), '请配对本机', 401)
      if (op === 'ticket') {
        check(local, '仅限本机', 403)
        return json(200, { token: ticket(s) })
      }
      if (['state', 'orcaMode', 'usageQuotas', 'usageDashboard', 'followHistory'].includes(op))
        return json(200, await api(op, a, session, local))
      check(!busy.has('orcaMode'), '正在切换本机连接，请稍后重试', 409)
      pendingApi++
      try {
        json(200, await api(op, a, session, local))
      } finally {
        pendingApi--
      }
    } catch (err) {
      json(err.status || 500, { error: err.status ? err.message : '操作失败，请检查连接或输入' })
    }
  })
  server.once('listening', tasks.start)
  server.once('close', phone.stop)
  server.once('close', tasks.close)
  server.once('close', jobs.close)
  server.once('close', () => void memory.close())
  return {
    server,
    jobs,
    refresh,
    engine: e,
    phone,
    setRelay: (v) => {
      relayOnline = v
    },
  }
}
