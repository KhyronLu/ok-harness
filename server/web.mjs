import { estimate } from './usage.mjs'
import { historyFor } from './context.mjs'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { check, line, hash, uid, secret, stateOf } from './store.mjs'
import { collaboration } from './collaboration.mjs'
import { engine } from './engine.mjs'
import * as orca from './orca.mjs'
import { probeDesktop, desktopAgent, openDesktop, isDesktop } from './grok.mjs'
import { pickFolder, registerProject, threads, importHistory, syncHistory } from './projects.mjs'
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
    probe = load === orca.inventory ? probeDesktop : async () => null,
    sendDesktop,
    historyList = threads,
    readHistory,
  } = {},
) {
  let relayOnline = false,
    loading = true,
    epoch = uid()
  const changes = s.db.prepare('SELECT total_changes() AS n')
  const externalChanges = s.db.prepare('PRAGMA data_version')
  let inv = { online: false, projects: [], agents: [] }
  function updateDesktop(status) {
    inv.desktop = status
    if (status?.bot) {
      const k = 'desktop:' + desktopAgent(status.bot).id
      if (!s.get(k)) s.set(k, { bot: status.bot })
    }
    epoch = uid()
  }
  const refresh = async () => {
    const [data, status] = await Promise.all([load(), probe()])
    inv = { ...data }
    updateDesktop(status)
    loading = false
    epoch = uid()
  }
  const e = engine(s, () => inv, ask, sendDesktop)
  const jobs = collaboration(s, e)
  const busy = new Set(),
    previews = new Map()
  function preview(r) {
    if (!r?.origin || r.usage || r.kind !== 'chat') return
    if (previews.get(r.id)?.seq === r.origin.through) return previews.get(r.id)
    const h = historyFor(s, r, r.origin.through + 1, 180000)
    const stats = {
      seq: r.origin.through,
      preview: true,
      via: r.origin.source === 'codex' ? 'Codex 历史' : 'Orca 历史',
      used: estimate(h.text),
      estimatedUsed: true,
      history: { total: h.total, partial: h.partial, included: h.included },
    }
    previews.set(r.id, stats)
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
  async function api(op, a, session, local) {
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
        const mode = a.list ? 'list' : a.target ? 'select' : 'connect'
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
    if (op === 'folder') {
      check(local, '仅限本机', 403)
      return exclusive('pick', pickFolder)
    }
    if (op === 'projectAdd') {
      check(local, '仅限本机', 403)
      return exclusive('register', async () => {
        const path = await registerProject(a)
        inv.projects = await orca.projectList()
        epoch = uid()
        const p = inv.projects.find((p) => p.path === path)
        check(p, '已添加到 Orca，请稍后刷新项目列表')
        return p
      })
    }
    if (op === 'syncHistory') {
      check(local, '仅限本机', 403)
      const r = s.room(a.id)
      return exclusive('sync:' + r.id, () => syncHistory(s, e.project(r.project), r.id, readHistory))
    }
    if (op === 'projectThreads' || op === 'importHistory') {
      check(local, '导入本机历史仅限本机使用', 403)
      const p = e.project(a.project)
      check(p?.path, '请刷新项目列表')
      return op === 'projectThreads'
        ? historyList(p, a.cursor, a.archived === true)
        : exclusive('import:' + a.source + ':' + a.thread, () =>
            importHistory(
              s,
              p,
              a.source,
              a.thread,
              readHistory,
              a.archived === true,
              inv.agents.find((x) => x.id === a.source),
            ),
          )
    }
    if (op === 'logout') {
      s.set('auth:' + session, null)
      return {}
    }
    if (op === 'refresh') {
      await refresh()
      return {}
    }
    if (op === 'workerOpen') {
      const task = s.task(a.taskId)
      check(task.kind === 'orca' && task.workspace)
      await orca.orca('worktree', 'activate', '--worktree', 'id:' + task.workspace)
      return {}
    }
    if (op === 'open') {
      check(e.project(a.id))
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
        e.partials.get(a.id)?.length,
        e.meters.get(a.id)?.durationMs,
      ].join(':')
      if (a.revision === revision) return { unchanged: true }
      const rooms = s.rooms()
      const r = a.id ? rooms.find((r) => r.id === a.id) : null
      const selected = r
        ? {
            ...r,
            status: stateOf(r),
            usage: r.usage || preview(r),
            collaboration: r.batch ? jobs.group(r.batch) : undefined,
            checkingOrca: Boolean(s.get('orca-pending:' + r.id)),
            checkingDesktop: Boolean(s.get('grok-pending:' + r.id)),
            partial: e.partials.get(r.id),
            liveUsage: e.meters.get(r.id),
            messages: s.read(r.id, a.since || 0, 2000),
            tasks: s
              .list('task:')
              .filter((t) => t.meetingId === r.id)
              .map((t) => (t.kind === 'relay' ? { ...t, thread: s.read(t.id) } : t)),
          }
        : null
      return {
        online: inv.online,
        loading,
        relayOnline,
        revision: selected?.messages.length === 2000 ? null : revision,
        local,
        projects: inv.projects,
        desktop: local ? inv.desktop : null,
        agents: e.roster().map((a) => (!local && a.desktop ? { ...a, disabled: true } : a)),
        limit: s.get('limit') || 6,
        rooms: rooms.map(({ id, topic, kind, pin, updated, state, members, project, origin, sessions }) => ({
          id,
          project,
          origin,
          session: kind === 'chat' ? sessions[members[0]] : undefined,
          topic,
          kind,
          pin,
          updated,
          state,
          members,
        })),
        selected,
        externalTasks: s
          .list('task:')
          .filter((t) => !t.meetingId && t.kind === 'relay')
          .map((t) => ({ ...t, thread: s.read(t.id) })),
      }
    }
    const files = ['create', 'post'].includes(op) && a.files ? await prepareFiles(a.files) : []
    return e.action(op, a, { local, files })
  }
  const server = createServer(async (req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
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
          !busy.size && !jobs.busy.size && !e.running.size && !s.rooms().some((r) => r.summarizing),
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
      json(200, await api(op, a, session, local))
    } catch (err) {
      json(err.status || 500, { error: err.status ? err.message : '操作失败，请检查连接或输入' })
    }
  })
  server.once('close', jobs.close)
  return {
    server,
    jobs,
    refresh,
    engine: e,
    setRelay: (v) => {
      relayOnline = v
    },
  }
}
