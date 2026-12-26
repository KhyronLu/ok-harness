import { windows, samePath, pathKey } from './windows.mjs'
import { projectDiscovery } from './discovery.mjs'
import { continuations } from './continuation.mjs'
import { phones } from './phone.mjs'
import { historyFollower, nativeSnapshot } from './follow.mjs'
import { installedClients, desktopNew, observedModels } from './desktop-new.mjs'
import { sharedCodex } from './codex-shared.mjs'
import { agentSessions, ownSession } from './sessions.mjs'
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
import { setTimeout as delay } from 'node:timers/promises'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { storageIssue, check, line, hash, uid, secret, stateOf } from './store.mjs'
import { canCoordinate, engine } from './engine.mjs'
import { base, inventory as loadLocal } from './inventory.mjs'
import { probeDesktop, desktopAgent, openDesktop, isDesktop } from './grok.mjs'
import { openTransfer } from './client-transfer.mjs'
import { saveTransfer, manualName } from './transfer-record.mjs'
import { sidecar } from './agy-sidecar.mjs'
import { windowPermissions } from './window-access.mjs'
import { geminiDesktop, geminiId } from './gemini.mjs'
import { officialLogin } from './official-login.mjs'
import {
  pickFolder,
  registerProject,
  rememberLocal,
  checkDirectory,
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
import { pendingTree, resolveTree, treeBase, treeChanges, verifyTree } from './worktrees.mjs'
import { blockedText } from './undo.mjs'
import { library } from './library.mjs'
import { backups } from './backup.mjs'
import { exportMarkdown } from './export.mjs'
import { searchMessages } from './search.mjs'
import { updates } from './updates.mjs'
import { branches, checkGitIdle, switchBranch, worktreeChanges } from './branches.mjs'
import { prepareFiles, readFile } from './files.mjs'
import { tool } from './relay.mjs'
import { clearFailures, failures } from './failures.mjs'
import { macApp, notices } from './system.mjs'
import pkg from '../package.json' with { type: 'json' }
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
    load = loadLocal,
    ask,
    shutdown,
    probe = !windows && load === loadLocal ? probeDesktop : async () => null,
    transfer = openTransfer,
    manageSidecar = sidecar.manage,
    permissions = process.platform === 'darwin' && load === loadLocal ? windowPermissions : null,
    sendDesktop,
    gemini = process.platform === 'darwin' && load === loadLocal ? geminiDesktop(s) : null,
    accounts = load === loadLocal ? officialLogin() : null,
    historyList = threads,
    scanHistory,
    readHistory,
    readSnapshot = load === loadLocal ? nativeSnapshot : null,
    readActivity = (p, o, t) => (o.source === 'codex' ? codexActivity(p, o, t) : desktopActivity(p, o, t)),
    measurements,
    mobile,
    continuation,
    clients = process.platform === 'darwin' && load === loadLocal ? installedClients() : [],
    clientOps,
    shared = process.platform === 'darwin' && load === loadLocal ? sharedCodex() : null,
    checkCode = probeCode,
    memory = localMemory(),
    inspectChanges = worktreeChanges,
    sessions = load === loadLocal && !ask ? agentSessions(s) : null,
    // Lets the next start recognise which files this service came from.
    identity = {},
    releases = updates(s, { auto: load === loadLocal && !ask && process.env.OKH_UPDATES !== 'off' }),
    system = load === loadLocal && !ask && process.env.OKH_NOTIFY !== 'off' ? macApp() : null,
    copies = backups(s),
    autoBackup = load === loadLocal && !ask,
    // Open with the members found last time while they are checked again.
    remember = load === loadLocal && !windows,
  } = {},
) {
  let relayOnline = false,
    loading = true,
    settled = false,
    epoch = uid()
  // Serve the page this service was started with, even after the app on disk
  // was replaced, so an old service never answers a newer page.
  const pages = new Map()
  const pageFile = (name) => {
    if (!pages.has(name)) pages.set(name, readFileSync(join(dist, name)))
    return pages.get(name)
  }
  try {
    for (const name of ['index.html', ...readdirSync(join(dist, 'assets')).map((f) => 'assets/' + f)]) pageFile(name)
  } catch {}
  const follow = readSnapshot && historyFollower(s, readSnapshot, Date.now, shared)
  const changes = s.db.prepare('SELECT total_changes() AS n')
  const externalChanges = s.db.prepare('PRAGMA data_version')
  let inv = { projects: [], agents: [] }
  // Sessions this app keeps for its own conversations are not separate history.
  const others = (rows) => rows.filter((row) => !ownSession(s, row.source, row.id))
  const discovery = projectDiscovery(s, () => inv, scanHistory, undefined, others)
  let projectRevision = 0
  let checkingPermissions
  // Sidebar searches may expand every project at once. Bound simultaneous
  // CLI processes and database reads across all windows.
  const waiting = []
  let listing = 0
  async function listProject(...args) {
    if (listing >= 3) await new Promise((resolve) => waiting.push(resolve))
    else listing++
    try {
      const result = await historyList(...args)
      return result?.items ? { ...result, items: others(result.items) } : result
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
  // The saved list only decides what the page shows during the first check. A
  // member that has since gone away fails like any other unavailable member.
  const membersKey = 'last-members'
  async function openRemembered() {
    const last = remember && s.get(membersKey)
    if (last?.version !== pkg.version || !last.agents?.length) return
    for (const id of last.clients) if (!clients.includes(id)) clients.push(id)
    inv = {
      agents: last.agents,
      gemini: !!gemini,
      projects: await projectCatalog(s, process.platform === 'darwin' ? protectedProject : undefined),
    }
    loading = false
    epoch = uid()
  }
  const refresh = async (checkLogin = false) => {
    const first = loading
    const found = [...clients]
    if (first) await openRemembered()
    const nativeWindows = windows && load === loadLocal
    if (nativeWindows) {
      // A closed client must not silently turn an existing desktop draft into a CLI send.
      for (const id of await installedClients()) if (!clients.includes(id)) clients.push(id)
      deferLogin = !!accounts && clients.length > 0
    }
    const [data, status, geminiState, loginState] = await Promise.all([
      nativeWindows || shared ? load({ desktopClients: nativeWindows ? clients : ['codex'] }) : load(),
      probe(), gemini?.availability(), deferLogin && !checkLogin ? inv.loginState : accounts?.list(),
    ])
    if (first) clients.splice(0, clients.length, ...found)
    if ((shared || clients.includes('codex')) && load === loadLocal) {
      const a = data.agents.find((item) => item.id === 'codex')
      if (a && !a.models?.length) {
        const live = shared && await shared.list().catch(() => [])
        if (live?.length && !clients.includes('codex')) clients.push('codex')
        a.models = live?.length ? live : cachedCodexModels()
        a.model = a.models.find((m) => m.isDefault)?.id || a.models[0]?.id || ''
        a.observed = !live?.length
        a.shared = !!shared
      }
    }
    if (nativeWindows && clients.includes('antigravity')) {
      const a = data.agents.find((item) => item.id === 'antigravity')
      if (a) {
        a.models = observedModels([...(await antigravityModels()), ...s.rooms()], a.id)
        a.observed = true
      }
    }
    const defer = first && process.platform === 'darwin' ? protectedProject : undefined
    inv = { ...data, gemini: !!gemini, geminiState, loginState, projects: await projectCatalog(s, defer) }
    updateDesktop(status)
    loading = false
    settled = true
    if (remember) s.set(membersKey, { version: pkg.version, agents: inv.agents, clients })
    epoch = uid()
  }
  function inventory() {
    if (!clients.some((id) => inv.agents.some((a) => a.id === id && !a.models?.length))) return inv
    return { ...inv, agents: inv.agents.map((a) => {
      if (!clients.includes(a.id) || a.models?.length) return a
      return { ...a, observed: true, models: observedModels(s.rooms(),a.id) }
    }) }
  }
  const e = engine(s, inventory, ask, sendDesktop, inspectChanges, gemini, sessions, (r, kind) =>
    alerts.send(r, kind),
  )
  shared?.track?.(e.undo)
  const alerts = notices(s, (id) => e.roster().find((a) => a.id === id)?.name || '成员', system)
  shared?.listen?.((thread, kind) =>
    alerts.send(
      s.rooms().find((r) => r.origin?.source === 'codex' && r.origin.id === thread && !r.origin.detached),
      kind,
    ),
  )
  const phone = phones(s, dist, e, follow, { ...mobile, shared })
  const original = continuations(s, e, follow, phone.busy, { sidecar: process.platform === 'darwin' ? sidecar : null, ...continuation, shared })
  const startClient = desktopNew(s, e, clients, { ...clientOps, shared })
  const usageApi = dashboard(s, { readLimits: shared?.limits, ...measurements })
  // A turn is kept under its conversation, or under its Codex thread when the
  // desktop service ran it.
  const undoScopes = (r) => [r.id, ...(r.origin?.source === 'codex' && r.origin.id ? ['codex:' + r.origin.id] : [])]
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
      check(false, '不支持的任务类型')
    }
    return exclusive('task:' + a.taskId, async () => {
      const t = s.task(a.taskId)
      check(t.kind === 'note', '只有待办事项可以切换完成状态', 403)
      return s.saveTask({ ...t, state: t.state === 'completed' ? 'pending' : 'completed' })
    })
  }
  const working = (r) =>
    r.active ||
    e.running.has(r.id) ||
    e.reviewing.has(r.id) ||
    (r.origin?.source === 'codex' && shared?.owns(r.origin.id)) ||
    r.queue.length ||
    r.next ||
    s.get('grok-pending:' + r.id) ||
    phone.busy.has(r.id) ||
    busy.has('coordinate:' + r.id)
  const idleAt = (p) => !s.rooms().some((r) => samePath(e.project(r.project)?.path, p.path) && working(r))

  // A re-clone keeps the conversation history, never the old working
  // directory, previous approvals or Git snapshots. Include restorable chats.
  function releaseDirectory(p) {
    const rooms = [...s.rooms(), ...s.list('trash:').flatMap((x) => x.rooms)].filter((r) => r.project === p.id)
    check(idleAt(p) && !rooms.some((r) => r.summarizing || r.requestAccess || s.get('gemini-pending:' + r.id)),
      '请先完成或取消这个项目中未结束的任务', 409)
    check(!rooms.some((r) => pendingTree(s, r.id)), '项目还有独立工作树，请恢复原目录并先处理工作树', 409)
    const erase = s.db.prepare('DELETE FROM records WHERE k=?')
    for (const r of rooms) {
      if (sessions) {
        sessions.drop(r.id)
        sessions.dropGroup(r.id)
      } else {
        erase.run('session:' + r.id)
        s.db.prepare('DELETE FROM records WHERE k GLOB ?').run('session:' + r.id + '#*')
      }
      erase.run('undone:' + r.id)
      for (const scope of undoScopes(r)) erase.run('undo:' + scope)
      previews.delete(r.id)
    }
    for (const task of s.list('routine:'))
      if (task.project === p.id)
        s.set('routine:' + task.id, { ...task, enabled: false, next: null, pathKey: null, rev: uid() })
    phone.forget(p.id)
  }
  // Nothing is being answered, sent or written anywhere.
  const quiet = () =>
    !phone.busy.size &&
    !tasks.busy() &&
    !e.running.size &&
    !e.reviewing.size &&
    !s.rooms().some((r) => r.summarizing) &&
    ![...busy].some((key) => key !== 'restore')
  const lib = library(s, {
    busy: (r) =>
      working(r) || r.summarizing || s.get('gemini-pending:' + r.id)
        ? '还有没完成的回复，请等它结束，或先取消'
        : pendingTree(s, r.id)
          ? '还有未处理的独立工作树，请先应用或丢弃'
          : '',
    released(id) {
      sessions?.drop(id)
      sessions?.dropGroup(id)
      previews.delete(id)
    },
  })
  async function restoreBackup(a) {
    check(a.confirm === true, '请确认恢复这份备份', 403)
    const ready = () => check(quiet(), '请等待所有回复和任务完成后再恢复', 409)
    ready()
    await exclusive('restore', () => copies.restore(a.file, ready))
    sessions?.close()
    previews.clear()
    // The copy may have been made in the middle of an answer.
    e.recover()
    phone.forget()
    await refresh()
    epoch = uid()
    projectRevision++
  }
  const tasks = routines(s, e, usageApi, {
    ready: () =>
      settled && ![...busy].some((b) => b.startsWith('switch:') || b === 'restore'),
  })
  function revisionOf(id, local) {
    // SQLite data_version observes the relay connection, total_changes observes our own.
    return [
      epoch,
      changes.get().n,
      externalChanges.get().data_version,
      relayOnline,
      id,
      phone.busy.has(id),
      local && shared?.revision,
      local && e.approvals.revision(),
      e.trouble.get(id),
      e.partials.get(id)?.length,
      e.activities.get(id)?.revision,
      e.meters.get(id)?.durationMs,
      e.meters.get(id)?.tools?.length,
      e.meters.get(id)?.tools?.at(-1)?.state,
    ].join(':')
  }
  // Hold a state request until something changed, so a page shows progress as
  // it happens and an idle page does not rebuild the same snapshot every second.
  async function untilChanged(a, local, gone) {
    const end = Date.now() + 20000
    while (!gone() && Date.now() < end && a.revision === revisionOf(a.id, local))
      await delay(e.running.size || phone.busy.size ? 120 : 400)
  }
  async function api(op, a, session, local) {
    check(!busy.has('restore') || ['state', 'presence'].includes(op), '正在恢复备份，请稍候', 409)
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
            item.branch = result.current
          }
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
        'coordinate',
        'teamRun',
        'teamTask',
        'linkProject',
        'close',
        'task',
      ].includes(op)
    ) {
      const roomId = op === 'create' ? null : a.id || (a.taskId && s.get('task:' + a.taskId)?.meetingId)
      const p = e.project(op === 'create' ? a.project : roomId && s.get('room:' + roomId)?.project)
      check(!p?.path || !busy.has('switch:' + pathKey(p.path)), '此项目正在切换 Git 分支或撤销改动，请稍后重试', 409)
    }
    if (op === 'desktopNew') {
      check(local && clients.includes(a.source), '请在本机安装并登录对应客户端', 403)
      const p = e.project(a.project)
      const lock = p?.path ? 'switch:' + pathKey(p.path) : 'desktopNew'
      return exclusive(lock, async () => {
        if (shared && a.source === 'codex') return startClient(a)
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
    if (op === 'openTransfer' || op === 'saveTransfer' || op === 'agySidecar') {
      check(local && process.platform === 'darwin', '仅限本机 Mac', 403)
      if (op === 'agySidecar') return exclusive('agySidecar', () => manageSidecar(a.action))
      if (op === 'openTransfer')
        return exclusive(op, () => transfer({ client: a.client, body: a.body, bot: a.bot }))
      return saveTransfer(s, a)
    }
    if (op === 'windowPermissions') {
      check(local && process.platform === 'darwin' && permissions, '仅限本机 Mac', 403)
      // Several settings windows can open together during a cold Swift launch.
      checkingPermissions ??= permissions().finally(() => { checkingPermissions = null })
      return checkingPermissions
    }
    if (op === 'windowAccess') {
      check(local && process.platform === 'darwin', '仅限本机 Mac', 403)
      await openDesktop('access')
      return { ok: true }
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
    if (op === 'projectDirectory') {
      check(local, '检查目录仅限本机', 403)
      const p = inv.projects.find((p) => p.id === a.project)
      check(settled && p?.path, '请等待项目加载完成', 409)
      return exclusive('register', () => exclusive('switch:' + pathKey(p.path), async () => {
        const result = await checkDirectory(s, p, session, a, () => releaseDirectory(p))
        if (result.project) {
          const next = result.project
          if (!inv.projects.some((row) => row.id === next.repo)) Object.assign(next, { repo: next.id, main: true })
          inv.projects = inv.projects.map((row) => row.id === next.id ? next : row)
          projectRevision++
          epoch = uid()
        }
        return result
      }))
    }
    if (op === 'projectAdd') {
      check(local, '仅限本机', 403)
      return exclusive('register', async () => {
        check(!loading, '请等待本机项目加载完成')
        const path = await registerProject(a)
        const existing = inv.projects.find((p) => samePath(p.path, path))
        if (existing) {
          await verifyProject(s, existing)
          return existing
        }
        const p = await rememberLocal(s, path)
        inv.projects = [...inv.projects, p]
        epoch = uid()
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
      await verifyProject(s, project)
      const target = s.db.prepare('SELECT author,body,at FROM msgs WHERE room=? AND seq=?').get(r.id, a.seq)
      check(target, '原消息不在此对话中', 404)
      return exclusive('activity:' + r.id + ':' + a.seq, () => readActivity(project, r.origin, target))
    }
    if (op === 'approve') {
      check(local, '审批仅限本机', 403)
      return e.approvals.decide(a)
    }
    if (op === 'codexApproval') {
      check(local && shared, '仅限本机 Codex 桌面对话', 403)
      const r = s.room(a.id)
      check(original.describe(r)?.codex?.approval, '审批已失效，请查看原会话', 409)
      const cwd = await verifyProject(s, e.project(r.project))
      const current = s.room(a.id)
      const info = original.describe(current)
      check(current.state === 'open' && current.project === r.project && current.origin?.id === r.origin.id &&
        info?.mode === 'original' && info.codex?.approval, '审批已失效，请查看原会话', 409)
      return shared.decide(current.origin.id, cwd, a)
    }
    if (op === 'continuation' || op === 'original') {
      check(local, '原会话操作仅限本机', 403)
      if (op === 'continuation') return original.choose(a)
      const result = await original.submit(a)
      if (a.command === 'send') lib.wake(a.id)
      // Only a CLI turn has finished here. The other channels report later.
      if (a.command === 'send' && result.outcome === 'submitted') void alerts.send(s.room(a.id), 'done')
      return result
    }
    if (op === 'followHistory') {
      check(local && follow, '仅限本机', 403)
      const r = s.room(a.id)
      const project = e.project(r.project)
      if (project) await verifyProject(s, project)
      return follow(project, r.id, a.version)
    }
    if (op === 'syncHistory') {
      check(local, '仅限本机', 403)
      const r = s.room(a.id)
      if (r.project) await verifyProject(s, e.project(r.project))
      return exclusive('sync:' + r.id, () => syncHistory(s, e.project(r.project), r.id, readHistory))
    }
    if (op === 'projectThreads' || op === 'importHistory') {
      check(local, '导入本机历史仅限本机使用', 403)
      const p = e.project(a.project)
      check(p?.path, '请刷新项目列表')
      const indexOnly = op === 'projectThreads' && process.platform === 'darwin' && cachedProjectIndex(s, p)
      if (!indexOnly) await verifyProject(s, p)
      if (op === 'projectThreads') {
        const page = await listProject(p, a.cursor, a.archived === true, a.recent === true)
        if (!page?.items) return page
        // Deleted here, but still in the client: listed only when asked for.
        const removed = (t) => lib.hidden(t.source, t.id, t.updated)
        return {
          ...page,
          items: a.removed === true ? page.items.map((t) => (removed(t) ? { ...t, removed: true } : t)) : page.items.filter((t) => !removed(t)),
        }
      }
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
        if (a.bulk === true) {
          if (lib.hidden(a.source, a.thread)) return { preserved: true }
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
        const opened = await importHistory(
          s,
          p,
          a.source,
          a.thread,
          readHistory,
          a.archived === true,
          inv.agents.find((x) => x.id === a.source),
          undefined,
          !inv.agents.find((x) => x.id === a.source)?.disabled,
        )
        lib.reveal(a.source, a.thread)
        return opened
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
    if (op === 'limit') {
      check(Number.isInteger(a.limit) && a.limit > 0 && a.limit <= 20)
      return s.set('limit', a.limit)
    }
    if (op === 'persona') {
      const provider = a.provider
      check(base.includes(provider) || provider === 'workbuddy')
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
    if (op === 'presence') {
      check(local, '仅限本机', 403)
      return alerts.presence(a)
    }
    if (op === 'system') {
      check(local, '仅限本机', 403)
      if (typeof a.notify === 'boolean') s.set('notify', a.notify)
      if (a.clearFailures === true) clearFailures(s)
      const login = system ? await system.login(['on', 'off'].includes(a.login) ? a.login : 'status') : null
      return {
        app: !!system,
        notify: alerts.enabled(),
        permission: system ? await system.status() : null,
        login,
        failures: failures(s).map((f) => ({ ...f, name: e.roster().find((m) => m.id === f.member)?.name || f.member })),
      }
    }
    if (op === 'search') return searchMessages(s, a.query)
    if (op === 'library') {
      check(local, '整理对话仅限本机', 403)
      if (['archive', 'unarchive'].includes(a.action)) lib.archive(a.ids, a.action === 'archive')
      else if (a.action === 'delete') {
        lib.trash(a.ids)
        phone.forget()
      } else if (a.action === 'restore') lib.restore(a.ids)
      else if (a.action === 'purge') {
        check(a.confirm === true, '请确认永久删除', 403)
        await exclusive('library', () => lib.purge(a.ids))
      } else check(!a.action)
      if (a.action) projectRevision++
      return { deleted: lib.deleted() }
    }
    if (op === 'export') {
      check(local, '导出仅限本机', 403)
      const r = s.room(a.id)
      const result = exportMarkdown(s, r, {
        name: (id) =>
          id === 'me' ? '你'
            : id === 'claude-history' ? (r.origin?.client === 'cli' ? 'Claude Code' : 'Claude Desktop')
              : e.roster().find((m) => m.id === id)?.name || manualName(id) || id,
        project: e.project(r.project)?.name,
      })
      check(Buffer.byteLength(result.text) <= 8 * 1024 * 1024, '这条对话超过 8 MB，暂时不能导出')
      return result
    }
    if (op === 'backups') {
      check(local, '备份仅限本机管理', 403)
      if (a.action === 'create') await copies.make()
      else if (a.action === 'restore') await restoreBackup(a)
      else check(!a.action)
      return { folder: copies.dir, issue: copies.issue()?.message, items: await copies.list() }
    }
    if (op === 'release') {
      check(local, '仅限本机', 403)
      return releases.change(a)
    }
    if (op === 'turnUndo') {
      check(local && a.confirm === true, '请在本机确认撤销', 403)
      const r = s.room(a.id)
      const p = e.project(r.project)
      check(p?.path, '请刷新本机项目')
      const found = undoScopes(r)
        .flatMap((scope) => e.undo.turns(scope).map((turn) => ({ scope, turn })))
        .find((v) => v.turn.id === a.turn)
      check(found, '找不到这一轮的改动，请刷新', 404)
      return exclusive('switch:' + pathKey(p.path), async () => {
        check(idleAt(p), '此项目仍有回复或任务在运行，请完成后再撤销', 409)
        const { scope, turn } = found
        let cwd = await verifyProject(s, p)
        if (turn.tree) {
          const tree = pendingTree(s, r.id)
          check(tree?.id === turn.tree && !tree.applied, '独立工作树已处理，不能再撤销这一轮', 409)
          cwd = await verifyTree(s, p, tree)
        }
        await checkGitIdle(cwd)
        const redo = a.redo === true
        await e.undo.apply(scope, turn.id, cwd, redo)
        const names = turn.files.slice(0, 12).map((f) => f.path).join('、') + (turn.count > 12 ? ' 等 ' + turn.count + ' 个文件' : '')
        const changes = r.work && (await (turn.tree ? treeChanges(s, p, pendingTree(s, r.id)) : inspectChanges(cwd)).catch(() => null))
        s.tx(() => {
          // The member that made the edits is told with the next message.
          if (scope === r.id && r.kind === 'chat')
            s.set('undone:' + r.id, '用户' + (redo ? '恢复' : '撤销') + '了你之前一轮对这些文件的改动：' + names)
          const now = s.room(r.id)
          if (changes && now.work) now.work.changes = { ...changes, at: Date.now() }
          s.save(now)
        })
        return { id: r.id }
      })
    }
    if (op === 'review') {
      check(local, '请在本机发起审查', 403)
      const r = s.room(a.id)
      const p = e.project(r.project)
      check(!phone.busy.has(r.id) && !original.describe(r)?.codex, '请等待当前回复完成', 409)
      check(!p?.path || !busy.has('switch:' + pathKey(p.path)), '此项目正在切换 Git 分支或撤销改动，请稍后重试', 409)
      return e.review(a, local)
    }
    if (op === 'reviewStop') return e.stopReview(a, local)
    if (op === 'teamTree') {
      check(local, '请在本机管理工作树', 403)
      const r = s.room(a.id)
      const p = e.project(r.project)
      check(r.group && p?.path && r.work?.ended && idleAt(p), '请等待项目空闲后再处理工作树', 409)
      return exclusive('switch:' + pathKey(p.path), () => resolveTree(s, p, r, a, () => idleAt(p)))
    }
    if (op === 'teamCheck' || (op === 'teamRun' && a.access === 'workspace-write')) {
      check(local, '请在本机让团队开工', 403)
      const r = s.room(a.id)
      const p = e.project(r.project)
      check(r.group && p?.path, '请先给群聊关联一个本机项目')
      const binding = projectKey(s, p)
      const changed = '关联项目已变化，请重新打开分工并确认项目'
      check(a.project === r.project && (op === 'teamCheck' || a.projectKey === binding), changed, 409)
      const cwd = await verifyProject(s, p)
      const pending = pendingTree(s, r.id)
      const isolated = a.isolated === true
      let state
      if (isolated && pending) {
        await verifyTree(s, p, pending)
        state = { git: true, base: pending.base, ref: pending.ref, treeId: pending.id }
      } else if (isolated) state = await treeBase(cwd)
      else state = await inspectChanges(cwd)
      // Both filesystem operations yield to other clients. Recheck the room
      // and catalog before accepting the result or entering the engine.
      check(s.room(a.id).project === r.project && projectKey(s, e.project(r.project)) === binding, changed, 409)
      check(!busy.has('switch:' + pathKey(p.path)), '此项目正在切换 Git 分支或撤销改动，请稍后重试', 409)
      if (op === 'teamCheck') return { ...state, projectKey: binding }
      if (isolated) {
        check(
          state.git && state.base && state.base === a.base && state.ref === a.ref && state.treeId === a.treeId,
          '工作树或分支已变化，请重新确认',
          409,
        )
        return e.action(op, { ...a, baseline: 0 }, { local })
      }
      check(state.git || a.allowDirty === true, '这个项目不是 Git 仓库，改动无法用 git 检查或撤销。请确认后再开工', 409)
      check(
        !state.count || a.allowDirty === true,
        '项目里已有 ' + state.count + ' 处未提交的改动，团队的修改会和它们混在一起。请先提交或暂存，或确认后再开工',
        409,
      )
      a.baseline = state.count
    }
    if (op === 'coordinate')
      return exclusive('coordinate:' + a.id, () => e.coordinate(a.id, a.mode, a.leader))
    if (op === 'thread')
      return tool(s, 'host', 'relay_post_message', { thread: a.taskId, body: a.body, key: a.key })
    if (['task', 'toggle'].includes(op)) return taskAction(op, a)
    if (op === 'state') {
      const revision = revisionOf(a.id, local)
      if (a.revision === revision) return { unchanged: true }
      const rooms = s.rooms()
      const r = a.id ? rooms.find((r) => r.id === a.id) : null
      const mode = local && r ? original.describe(r) : undefined
      const archived = local && r && s.get('run:' + r.id)
      const selected = r
        ? {
            ...r,
            continuation: mode,
            followable: !!mode?.followable,
            status: stateOf(r),
            usage: r.usage || preview(r),
            historyRun: archived?.historyLabel && {
              label: archived.historyLabel,
              result: typeof archived.result === 'string' ? archived.result : undefined,
            },
            checkingDesktop: Boolean(s.get('grok-pending:' + r.id) || s.get('gemini-pending:' + r.id)),
            geminiTitle: local && r.members.includes(geminiId) ? s.get('gemini-link:' + r.id)?.title : undefined,
            trouble: e.trouble.get(r.id),
            approval: local ? e.approvals.current(r.id) : undefined,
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
            reviews: local ? e.reviews(r.id) : undefined,
            turns: local
              ? undoScopes(r).flatMap((scope) =>
                  e.undo.turns(scope).map(({ before, after, root, cwd, ...turn }) => ({
                    ...turn,
                    native: scope !== r.id,
                    note: blockedText(turn.reason),
                  })),
                )
              : undefined,
            // The file summary is attached after the reply was delivered.
            changes: Object.fromEntries(
              s.latest(r.id, 6).flatMap((m) => (m.changes ? [[m.seq, m.changes]] : [])),
            ),
            tasks: s
              .list('task:')
              .filter((t) => t.meetingId === r.id)
              .map((t) => (t.kind === 'relay' ? { ...t, thread: s.read(t.id) } : t)),
          }
        : null
      return {
        version: pkg.version,
        stamp: s.get('data-stamp') || undefined,
        backupIssue: local ? copies.issue()?.message : undefined,
        release: local ? releases.notice() : undefined,
        updateWaiting: local ? s.get('service-update')?.version : undefined,
        reminders: local ? tasks.unread() : 0,
        codeEnabled: local && !!s.get('claude-method'),
        usageCaps: preferences(s),
        loading,
        checking: !settled,
        relayOnline,
        revision: selected?.messages.length === 2000 ? null : revision,
        macWindowChecks: local && process.platform === 'darwin',
        canCheckPermissions: local && process.platform === 'darwin' && !!permissions,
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
            ...(local && clients.includes(a.id) ? { client: true, clientOnly: !!a.disabled, clientFirst: !!a.shared || windows } : {}),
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
            archived,
          }) => ({
            archived,
            sideOf,
            group,
            awaitingApproval: !!(
              local &&
              (e.approvals.current(id) || (origin?.source === 'codex' && shared?.pending?.(origin.id)))
            ),
            id,
            project,
            origin,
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
    // Attachment processing can outlive a directory change in another window.
    if (['create', 'post'].includes(op) && ['workspace-write', 'danger-full-access', 'ask'].includes(a.access)) {
      const p = e.project(op === 'create' ? a.project : s.room(a.id).project)
      check(p?.generation === a.generation && !(p?.path && busy.has('switch:' + pathKey(p.path))),
        '项目目录正在切换或已更换，请刷新并重新选择权限', 409)
    }
    if (a.id && ['post', 'model', 'handoff', 'undoHandoff', 'resume', 'round', 'pause'].includes(op))
      check(!phone.busy.has(a.id), '正在向原会话发送，请稍候', 409)
    if (['handoff', 'close'].includes(op) && a.id && shared)
      check(!original.describe(s.room(a.id))?.codex, '请先等待当前 Codex 任务完成或停止任务', 409)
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
          return json(200, { ...identity, proof: proof(s, url.slice(8)) })
        check(url === '/' || /^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(url), '未找到', 404)
        const data = pageFile(url === '/' ? 'index.html' : url.slice(1))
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
      if (uploads || op === 'saveTransfer') check(s.get('auth:' + session)?.expires > Date.now(), '请配对本机', 401)
      let size = 0,
        buf = []
      for await (const chunk of req) {
        size += chunk.length
        check(
          size <= (uploads ? 17 * 1024 * 1024 : op === 'saveTransfer' ? 600000 : 200000),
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
          quiet() && !busy.size && !copies.busy(),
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
      if (op === 'state' && a.wait === true && typeof a.revision === 'string') {
        await untilChanged(a, local, () => res.destroyed || !server.listening)
        if (res.destroyed) return
      }
      json(200, await api(op, a, session, local))
    } catch (err) {
      json(err.status || 500, {
        error: err.status ? err.message : storageIssue(err) || '操作失败，请检查连接或输入',
        windowCode: err.windowCode,
      })
    }
  })
  server.once('listening', tasks.start)
  server.once('listening', releases.start)
  server.once('close', releases.stop)
  let pruning
  server.once('listening', () => {
    pruning = setTimeout(async () => {
      await Promise.resolve(lib.sweep()).catch(() => {})
      await e.undo.prune().catch(() => {})
    }, 60000).unref()
    if (autoBackup) copies.start()
  })
  server.once('close', copies.stop)
  server.once('close', () => clearTimeout(pruning))
  server.once('close', () => shared?.close?.())
  server.once('close', () => sessions?.close())
  server.once('close', phone.stop)
  server.once('close', tasks.close)
  server.once('close', () => void memory.close())
  return {
    server,
    sessions,
    refresh,
    engine: e,
    phone,
    setRelay: (v) => {
      relayOnline = v
    },
  }
}
