import { check, hash, line, secret, uid } from './store.mjs'
import { mirror, verifyProject } from './projects.mjs'
import { presentMessage } from './imported.mjs'
import { bridge, target } from './phone-bridge.mjs'
import { phoneListener } from './phone-listener.mjs'
import { push, pushKey, subscription } from './phone-push.mjs'

const scopeReason = {
  select: '请先打开 Codex 或 Antigravity 单聊，或已关联项目的群聊',
  offline: '项目未连接，请先在 Mac 上检查项目目录',
  archived: '归档对话无法实时跟随，请先在原客户端取消归档',
  independent: '已选择独立续写，请先在 Mac 发出第一条消息或切回原会话',
}

export function phones(
  s,
  dist,
  e,
  follow,
  { control = bridge, shared, sendPush = push, now = Date.now, ...options } = {},
) {
  const listener = phoneListener(s, dist, remote, options)
  const busy = new Set()
  const stopped = new Map()
  let invite,
    pending,
    timer,
    ticking = false
  function clean() {
    s.db
      .prepare(
        "DELETE FROM records WHERE (k GLOB 'phone:*' AND json_extract(v,'$.expires')<=?) OR (k GLOB 'phone-action:*' AND json_extract(v,'$.at')<?)",
      )
      .run(now(), now() - 30 * 86400000)
  }
  const devices = () => s.list('phone:').filter((d) => d?.expires > now())
  const last = s.db.prepare('SELECT seq,author,at FROM msgs WHERE room=? ORDER BY seq DESC LIMIT 1')
  const erase = (key) => s.db.prepare('DELETE FROM records WHERE k=?').run('phone:' + key)
  const device = (key, host) => {
    const d = s.get('phone:' + key)
    check(
      d && d.expires > now() && d.host === host && listener.info?.host === host,
      '配对已失效，请重新扫码',
      401,
    )
    return d
  }
  function scope(id) {
    const r = s.room(id),
      member = r.members[0],
      direct =
        r.kind === 'chat' &&
        !r.sideOf &&
        !r.handoff &&
        r.members.length === 1 &&
        ['codex', 'antigravity'].includes(member),
      team = r.kind === 'meeting' && r.group && !r.sideOf && r.members.length >= 2
    check(direct || team, scopeReason.select)
    const project = e.project(r.project)
    check(!r.project || (project?.path && !project.offline), scopeReason.offline, 409)
    const original =
      direct &&
      r.origin?.source === member &&
      !r.origin.detached &&
      r.origin.through === last.get(id)?.seq &&
      !r.active &&
      !r.queue.length
    check(!original || !r.origin.archived, scopeReason.archived)
    check(!original || !r.independent, scopeReason.independent)
    const directCodex = !!(shared && original && member === 'codex' && r.origin.client !== 'cli')
    const viewOnly = original && (r.origin.client === 'cli' || !!r.nativeChoice || !!r.useSidecar)
    // Lock each grant to the reviewed route. A desktop handoff or local
    // continuation invalidates a grant rather than redirecting a phone message.
    const route = team ? 'harness' : original ? 'native' : 'harness'
    return {
      id,
      member: direct ? member : undefined,
      group: !!team,
      members: r.members,
      route,
      viewOnly,
      directCodex,
      signature: hash(
        JSON.stringify([r.members, team, route, r.project, project?.path, r.origin?.id, ...(directCodex ? ['appServer'] : []), ...(viewOnly ? ['cli'] : []),
          ...(project?.generation ? [project.generation] : [])]),
      ),
    }
  }
  function valid(g) {
    check(g && scope(g.id).signature === g.signature, '对话成员或接续方式已变化，请在 Mac 重新授权', 409)
    return g
  }
  function grant(id, write) {
    const g = scope(id)
    return { ...g, write: write === true && !g.viewOnly && !g.group, seen: last.get(id)?.seq || 0 }
  }
  function names(r) {
    const roster = typeof e.roster === 'function' ? e.roster() : []
    return Object.fromEntries(r.members.map((id) => [id, roster.find((a) => a.id === id)?.name || id]))
  }
  function teamView(r) {
    if (!r.group) return
    const work = r.work
    return work
      ? {
          state: work.state,
          phase: r.phase || '',
          access: work.access,
          lead: work.lead,
          tasks: (Array.isArray(work.tasks) ? work.tasks : []).map(({ id, title, target, state, error }) => ({
            id,
            title,
            target,
            state,
            error,
          })),
        }
      : { state: r.state === 'closed' ? 'done' : 'idle', phase: '', tasks: [] }
  }
  function view(g) {
    const r = s.room(g.id)
    return {
      id: g.id,
      topic: r.topic,
      member: g.member,
      group: g.group,
      members: g.members,
      memberNames: names(r),
      route: g.route,
      viewOnly: g.viewOnly,
      directCodex: g.directCodex,
      write: g.write,
      team: teamView(r),
    }
  }
  async function snapshot(g, force = false) {
    valid(g)
    const project = e.project(s.room(g.id).project)
    if (project) await verifyProject(s, project)
    let snap
    if (g.route === 'native') {
      check(follow, '自动同步未就绪', 503)
      snap = await follow(project, g.id, undefined, true, force)
    }
    valid(g)
    const r = s.room(g.id),
      end = last.get(g.id)
    const turn = g.directCodex ? snap.native?.turn : end?.seq
    const interrupted = snap && (snap.native?.ended || (stopped.has(g.id) && stopped.get(g.id) === turn))
    const active = snap ? !!snap.pending && !interrupted : !!(r.active || r.queue.length)
    // The live connection can close while the same turn is still running.
    // A paired phone only needs the decision, never the desktop identifiers.
    const canStop = g.directCodex && g.write
      ? !!(active && shared.canInterrupt(r.origin.id, snap.native?.turn, project?.path))
      : undefined
    const token = hash(JSON.stringify([g.signature, active, r.turn, r.state, end?.seq, snap?.native?.turn, canStop]))
    const activeMember = r.active || r.queue?.[0] || r.work?.lead || g.member
    const activity =
      snap?.trailing || (snap ? snap.activity : active ? e.activities.get(g.id)?.members?.[activeMember] : null)
    const partial = active ? e.partials.get(g.id) : null
    const team = teamView(r)
    const status = g.group
      ? active
        ? 'running'
        : team?.state === 'stopped'
          ? 'stopped'
          : team?.state === 'failed'
            ? 'failed'
            : team?.state === 'done'
              ? 'done'
              : 'idle'
      : active
        ? 'running'
        : r.state === 'paused'
          ? 'paused'
          : interrupted
            ? 'stopped'
            : end?.author === g.member
              ? 'done'
              : 'idle'
    return { r, snap, end, token, status, active, canStop, activity, partial, team }
  }
  function rows(r, before) {
    const ids = s.db
      .prepare('SELECT seq FROM msgs WHERE room=? AND seq<? ORDER BY seq DESC LIMIT 21')
      .all(r.id, before || Number.MAX_SAFE_INTEGER)
    const count = Math.min(20, ids.length)
    const messages = count
      ? s.read(r.id, ids[count - 1].seq - 1, count).map((m) => {
          const { seq, author, body, at } = presentMessage(r, m)
          return { seq, author, body, at, activity: m.hasActivity ? s.get('activity:' + seq) : undefined }
        })
      : []
    return { messages, more: ids.length > count }
  }
  async function remote(op, a, key, host, relay) {
    if (op === 'pair') {
      check(
        invite && invite.expires > now() && typeof a.token === 'string' && hash(a.token) === invite.hash,
        '二维码已使用或过期，请重新生成',
        401,
      )
      const { g, expires } = invite
      invite = null
      pending = { key, g: valid(g), host, expires, code: secret().slice(0, 6).toUpperCase() }
      return { code: pending.code }
    }
    if (op === 'list' && pending?.key === key && pending.expires > now()) return { code: pending.code }
    const d = device(key, host)
    if (op === 'list')
      return { rooms: d.grants.map(view), push: relay ? pushKey(s) : null, subscribed: !!d.sub }
    if (op === 'leave') {
      erase(key)
      return { ok: true }
    }
    if (op === 'notify') {
      check(relay, '局域网使用页面内提醒', 403)
      d.sub = a.sub ? subscription(a.sub) : null
      for (const g of d.grants) g.seen = last.get(g.id)?.seq || 0
      s.set('phone:' + key, d)
      return { ok: true }
    }
    const auth = () => {
      const g = device(key, host).grants.find((x) => x.id === a.id)
      check(g, '未授权此对话', 403)
      return valid(g)
    }
    const g = auth()
    if (op === 'older') {
      check(Number.isSafeInteger(a.before) && a.before > 0)
      return rows(s.room(g.id), a.before)
    }
    if (op === 'read') {
      const { r, snap, token, status, canStop, activity, partial, end, team } = await snapshot(g)
      auth()
      const rev = hash(
        JSON.stringify([
          token,
          snap?.version,
          partial,
          e.activities.get(g.id)?.revision,
          r.topic,
          g.write,
          status,
          team,
        ]),
      )
      if (a.rev === rev) return { unchanged: true }
      const seq = end?.seq || 0
      return { ...view(g), rev, token, status, canStop, seq, activity, partial, ...(a.seq === seq ? {} : rows(r)) }
    }
    check(['send', 'stop'].includes(op) && g.write, '这台手机仅可查看', 403)
    const request = line(a.key, 80)
    check(/^[\w-]{16,80}$/.test(request))
    const body = op === 'send' ? line(a.text, 6000) : ''
    const receipt = 'phone-action:' + hash(JSON.stringify([d.id, g.id, request]))
    const intent = hash(JSON.stringify([op, body, a.token]))
    const old = s.get(receipt)
    if (old) {
      check(old.intent === intent && old.result, '已提交过该操作，请先核对原对话', 409)
      return old.result
    }
    check(!busy.has(g.id) && !busy.has('native'), '正在处理其他操作，请稍候', 409)
    busy.add(g.id)
    if (g.route === 'native') busy.add('native')
    try {
      const { r, snap, token, active, canStop } = await snapshot(g, true)
      check(auth().write && a.token === token, '对话已更新，请确认后再操作', 409)
      if (op === 'stop') check(active, '该任务已结束', 409)
      if (g.directCodex) {
        if (op === 'stop') check(canStop, '只能停止由本机 Harness 发起的当前任务', 409)
        else check(!active, '请等 Codex 本轮回复结束后再发送', 409)
      }
      s.set(receipt, { intent, at: now() })
      let result
      if (g.route === 'native') {
        const origin = mirror(s, e.project(r.project), g.id)
        check(origin.through === snap.through, '原对话已变化', 409)
        const outcome = shared && origin.source === 'codex'
          ? (await shared.submit({
              phone: true, threadId: origin.id, native: snap.native, cwd: e.project(r.project).path, command: op, text: body,
            })).outcome
          : await control({ ...target(s, r, snap), command: op, text: body })
        if (outcome === 'stopped') stopped.set(g.id, g.directCodex ? snap.native.turn : origin.through)
        result = { outcome }
      } else {
        check(g.route === 'harness' && r.state === 'open', '请在 Mac 处理当前状态', 409)
        check(
          op === 'stop' || (!r.requestAccess && !r.hasFiles),
          '本轮带有临时权限或附件，请等回复后发送',
          409,
        )
        // Only an exact, previously approved direct chat. Never forward caller
        // options for models, files, permissions, projects, shell or tools.
        e.action(
          op === 'send' ? 'post' : 'stop',
          { id: r.id, body, expectedMember: g.member },
          { local: true },
        )
        result = { outcome: op === 'stop' ? 'stopped' : active ? 'queued' : 'sent' }
      }
      s.set(receipt, { intent, at: now(), result })
      return result
    } finally {
      busy.delete(g.id)
      if (g.route === 'native') busy.delete('native')
    }
  }
  // A phone on a local network never creates a push subscription or contacts
  // any outside service. Only explicitly subscribed devices need background reads.
  async function tick() {
    if (ticking || !listener.info?.relay) return
    ticking = true
    try {
      for (const d of devices().filter((d) => d.sub && d.host === listener.info?.host)) {
        for (const item of d.grants) {
          try {
            const { status, end } = await snapshot(item)
            if (status !== 'done' || !end || (item.member === 'antigravity' && now() - end.at < 8000))
              continue
            const current = device(d.key, d.host)
            const g = current.grants.find((g) => g.id === item.id)
            if (!g || !current.sub || g.seen >= end.seq) continue
            await sendPush(s, current, { room: item.id, seq: end.seq })
            const updated = device(d.key, d.host),
              grant = updated.grants.find((g) => g.id === item.id)
            if (grant) {
              grant.seen = Math.max(grant.seen, end.seq)
              s.set('phone:' + d.key, updated)
            }
          } catch (err) {
            if ([404, 410].includes(err.statusCode)) {
              const latest = s.get('phone:' + d.key)
              if (latest) s.set('phone:' + d.key, { ...latest, sub: null })
            }
          }
        }
      }
    } finally {
      ticking = false
    }
  }
  function stop() {
    clearInterval(timer)
    invite = pending = null
    listener.stop()
  }
  async function admin(a) {
    const id = a.room
    switch (a.action) {
      case 'start':
        clean()
        await listener.start(a.address)
        if (listener.info.relay) timer = setInterval(() => void tick().catch(() => {}), 10000).unref()
        break
      case 'stop':
        stop()
        break
      case 'invite': {
        check(listener.info, '请先开启手机连接')
        const token = secret()
        pending = null
        invite = { hash: hash(token), expires: now() + 300000, g: grant(id, a.write) }
        return { url: 'https://' + listener.info.host + '/phone/#' + token, expires: invite.expires }
      }
      case 'cancel':
        invite = pending = null
        break
      case 'approve': {
        check(
          pending &&
            pending.code === a.code &&
            pending.expires > now() &&
            pending.host === listener.info?.host &&
            pending.g.id === id,
          '配对已失效',
          409,
        )
        const { key, host, g } = pending
        check(devices().length < 12, '请先移除不用的设备')
        s.set('phone:' + key, { id: uid(), host, key, grants: [valid(g)], expires: now() + 30 * 86400000 })
        pending = null
        break
      }
      case 'share':
      case 'revoke': {
        const d = devices().find((d) => d.id === a.device)
        check(d, '设备已失效', 404)
        if (a.action === 'revoke') {
          erase(d.key)
          break
        }
        check(d.host === listener.info?.host, '请使用原配对入口', 409)
        d.grants = d.grants.filter((x) => x.id !== id)
        check(d.grants.length < 10, '每台设备最多关联 10 条对话')
        d.grants.unshift(grant(id, a.write))
        s.set('phone:' + d.key, d)
        break
      }
      case 'access':
        return { outcome: await control({ command: 'access' }) }
      case 'probe': {
        const g = scope(id)
        check(!g.directCodex && g.route === 'native' && !g.viewOnly, '请先打开一条原桌面会话')
        const { r, snap } = await snapshot(g)
        return { outcome: await control({ ...target(s, r, snap), command: 'probe' }) }
      }
      default:
        check(a.action === 'status')
    }
    let room, reason
    try {
      room = view(scope(id))
      if (room.viewOnly)
        reason = s.room(id).useSidecar
          ? 'Sidecar 仅限本机操作，请在 Mac 上续写。'
          : s.room(id).origin.client === 'cli'
          ? '命令行原会话在手机上仅可查看，请在 Mac 上续写。'
          : '已指定原会话模型，手机仅可查看。要从手机发言，请先在 Mac 上选择「跟随原端模型」。'
    } catch (err) {
      reason = Object.values(scopeReason).includes(err.message) ? err.message : scopeReason.select
    }
    return {
      ...listener.options(),
      server: listener.info,
      room,
      reason,
      pending: pending && pending.expires > now() ? { code: pending.code, room: view(pending.g) } : null,
      devices: devices().map((d) => ({ id: d.id, expires: d.expires, rooms: d.grants.map(view) })),
    }
  }
  // Conversations that were deleted or replaced must not stay reachable.
  function forget(replacedProject) {
    const gone = (g) => {
      const r = s.get('room:' + g.id)
      return !r || (replacedProject && r.project === replacedProject)
    }
    for (const d of devices()) {
      const grants = d.grants.filter((g) => !gone(g)).map((g) => ({ ...g, seen: Math.min(g.seen, last.get(g.id)?.seq || 0) }))
      if (grants.length) s.set('phone:' + d.key, { ...d, grants })
      else erase(d.key)
    }
    if (invite && gone(invite.g)) invite = null
    if (pending && gone(pending.g)) pending = null
  }
  return {
    admin,
    forget,
    stop,
    tick,
    busy,
    get port() {
      return listener.port
    },
  }
}
