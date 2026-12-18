import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { check, line, hash, uid, secret, stateOf } from './store.mjs'
import { engine } from './engine.mjs'
import * as orca from './orca.mjs'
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
export function web(s, dist, { load = orca.inventory, ask, shutdown } = {}) {
  let relayOnline = false,
    loading = true,
    epoch = uid()
  const changes = s.db.prepare('SELECT total_changes() AS n')
  const externalChanges = s.db.prepare('PRAGMA data_version')
  let inv = { online: false, projects: [], agents: [] }
  const refresh = async () => {
    inv = await load()
    loading = false
    epoch = uid()
  }
  const e = engine(s, () => inv, ask)
  const busy = new Set()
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
      const p = e.project(r.project)
      check(p, '需要先关联 Orca 项目')
      const model = e.select([a.target], r.models)[a.target]
      return exclusive('create:' + r.id, async () => {
        const t = s.once('me', 'orca', line(a.key), () => s.makeTask({ ...data, kind: 'orca' }))
        check(s.task(t.id).state === 'pending', '请查看已有任务')
        s.saveTask({ ...t, state: 'creating' })
        try {
          const run = s.get('run:' + r.id) || s.set('run:' + r.id, await orca.prepareRun(p, r.topic))
          const ref = await orca.prepareTask(run, t, a.question)
          return s.saveTask({ ...t, ...ref, runId: run.runId, model, state: ref.gate ? 'gate' : 'ready' })
        } catch (err) {
          s.saveTask({ ...t, state: 'unknown' })
          throw err
        }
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
        check(t.state === 'ready' && a.confirm === true, '请确认派发')
        const p = e.project(s.room(t.meetingId).project)
        check(p, '项目已离线')
        s.saveTask({ ...t, state: 'starting' })
        try {
          return s.saveTask({ ...t, ...(await orca.dispatch(run, t, p, t.model)), state: 'dispatched' })
        } catch (err) {
          s.saveTask({ ...t, state: 'unknown' })
          throw err
        }
      }
      check(t.dispatchId)
      if (op === 'stopWorker') {
        check(a.confirm === true)
        await orca.stopWorker(t)
        return s.saveTask({ ...t, state: 'stopped' })
      }
      check(op === 'report')
      const data = await orca.report(t)
      return s.saveTask({ ...t, ...data, state: data.state === 'ready' ? 'dispatched' : data.state })
    })
  }
  async function api(op, a, session) {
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
      })
    }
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
      ].join(':')
      if (a.revision === revision) return { unchanged: true }
      const rooms = s.rooms()
      const r = a.id ? rooms.find((r) => r.id === a.id) : null
      const selected = r
        ? {
            ...r,
            status: stateOf(r),
            partial: e.partials.get(r.id),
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
        projects: inv.projects,
        agents: e.roster(),
        limit: s.get('limit') || 6,
        rooms: rooms.map(({ id, topic, kind, pin, updated, state, members }) => ({
          id,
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
    return e.action(op, a)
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
      let size = 0,
        buf = []
      for await (const chunk of req) {
        size += chunk.length
        check(size <= 200000, '数据太长', 413)
        buf.push(chunk)
      }
      const a = JSON.parse(Buffer.concat(buf)),
        op = url.slice(5)
      const cookie = remote ? '__Host-okh' : 'okh'
      if (op === 'shutdown') {
        check(local && shutdown && s.get('stop:' + hash(line(a.token))) > Date.now(), '未授权', 403)
        s.db.prepare('DELETE FROM records WHERE k=?').run('stop:' + hash(a.token))
        check(!busy.size && !e.running.size && !s.rooms().some((r) => r.summarizing), '仍有请求在运行', 409)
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
      const session = hash(
        req.headers.cookie
          ?.split(/; */)
          .find((x) => x.startsWith(cookie + '='))
          ?.slice(cookie.length + 1) || '',
      )
      check(s.get('auth:' + session)?.expires > Date.now(), '请配对本机', 401)
      if (op === 'ticket') {
        check(local, '仅限本机', 403)
        return json(200, { token: ticket(s) })
      }
      json(200, await api(op, a, session))
    } catch (err) {
      json(err.status || 500, { error: err.status ? err.message : '操作失败，请检查连接或输入' })
    }
  })
  return {
    server,
    refresh,
    engine: e,
    setRelay: (v) => {
      relayOnline = v
    },
  }
}
