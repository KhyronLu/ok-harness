import pkg from '../package.json' with { type: 'json' }
import { createServer } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { revive } from './service.mjs'
import { check, database, external, info, closeRoom, hash, uid } from './store.mjs'
const text = z.string().trim().min(1).max(24000),
  id = z.string().min(1).max(120),
  key = id.optional()
const roomKey = { meetingId: id },
  taskKey = { taskId: id }
const member = z.enum(['codex', 'antigravity', 'dsh', 'workbuddy', 'grok', 'claude'])
export const schema = {
  meeting_create: { topic: text, members: z.array(member).min(1), key },
  meeting_list: {},
  meeting_get: roomKey,
  meeting_invite: { ...roomKey, member, key },
  meeting_post: { ...roomKey, body: text, mentions: z.array(id).default([]), key },
  meeting_read: { ...roomKey, since: z.number().int().nonnegative().default(0) },
  meeting_close: { ...roomKey, summary: text, key },
  relay_create_task: { target: id, title: text, spec: text, meetingId: id.optional(), key },
  relay_list_tasks: { filter: id.optional() },
  relay_get_task: taskKey,
  relay_claim_task: { ...taskKey, key },
  relay_submit_result: { ...taskKey, outcome: z.enum(['succeeded', 'failed']), result: text, key },
  relay_post_message: { thread: id, body: text, key },
  relay_read_messages: { thread: id, since: z.number().int().nonnegative().default(0) },
}
const management = ['meeting_create', 'meeting_invite', 'meeting_close', 'relay_create_task']
const canSee = (actor, r) =>
  ((!r.group && r.kind === 'meeting') ||
    (r.kind === 'chat' && r.members.length === 1 && external(r.members[0]))) &&
  (actor === 'host' || r.members.includes(actor))
const taskVisible = (actor, t) =>
  t.kind === 'relay' && (actor === 'host' || t.target === actor || t.owner === actor)
export function notify(s, r, who) {
  if (!external(who)) return
  r.waiting[who] = { event: uid(), status: who === 'grok' ? 'queued' : 'manual' }
  s.save(r)
}
export function tool(s, actor, name, a) {
  const host = actor === 'host'
  check(
    !management.includes(name) || host || (name === 'relay_create_task' && actor.startsWith('agent:')),
    '没有管理权限',
    403,
  )
  const dedup =
    a.key ||
    (['meeting_post', 'relay_post_message', 'meeting_create', 'relay_create_task', 'meeting_close'].includes(
      name,
    )
      ? hash(JSON.stringify(a))
      : undefined)
  return s.once(actor, name, dedup, () => {
    const enabled = (id) => !external(id) || s.get('access:' + id)
    if (name === 'meeting_create') {
      check(a.members.every(enabled), '外部成员尚未启用')
      const r = s.create(a)
      for (const m of r.members) notify(s, r, m)
      return info(r)
    }
    if (name === 'meeting_list')
      return s
        .rooms()
        .filter((r) => canSee(actor, r))
        .map(info)
    if (name.startsWith('meeting_')) {
      const r = s.room(a.meetingId)
      check(canSee(actor, r), '未受邀', 403)
      if (name === 'meeting_get') return info(r)
      if (name === 'meeting_read') return s.read(r.id, a.since, 200)
      if (name === 'meeting_post') {
        if (host) for (const id of a.mentions) if (r.members.includes(id)) notify(s, r, id)
        return s.post(r, host ? 'me' : actor, a.body, a.mentions)
      }
      if (name === 'meeting_invite') {
        check(r.kind === 'meeting' && enabled(a.member) && r.state !== 'closed', '已结束或未启用')
        if (!r.members.includes(a.member)) {
          check(r.members.length < 12)
          r.members.push(a.member)
          notify(s, r, a.member)
          s.save(r)
        }
        return info(r)
      }
      if (name === 'meeting_close') {
        check(r.state !== 'closed', '会议已结束', 409)
        return info(s.save(closeRoom(r, a.summary)))
      }
    }
    if (name === 'relay_create_task') {
      check(external(a.target) && enabled(a.target), '外部成员尚未启用')
      if (a.meetingId)
        check(
          host && !s.room(a.meetingId).group && s.room(a.meetingId).members.includes(a.target),
          '请先邀请成员',
        )
      const t = s.makeTask({ ...a, owner: actor })
      if (t.target === 'grok') t.notice = 'queued'
      return s.saveTask(t)
    }
    if (name === 'relay_list_tasks')
      return s
        .list('task:')
        .filter(
          (t) => taskVisible(actor, t) && (!a.filter || [t.target, t.state, t.meetingId].includes(a.filter)),
        )
    const t = s.task(a.taskId || a.thread)
    check(taskVisible(actor, t), '无权访问', 403)
    if (name === 'relay_get_task') return t
    if (name === 'relay_read_messages') return s.read(t.id, a.since, 200)
    if (name === 'relay_post_message') return s.append(t.id, actor, a.body, [])
    check(actor === t.target, '只有受托人可以执行', 403)
    if (name === 'relay_claim_task') {
      if (t.claimed === actor) return t
      check(t.state === 'pending', '不可领取', 409)
      t.claimed = actor
      t.state = 'claimed'
      return s.saveTask(t)
    }
    if (name === 'relay_submit_result') {
      if (t.state === a.outcome && t.result === a.result) return t
      check(t.claimed === actor && t.state === 'claimed', '请先领取，已完成的结果不可改写', 409)
      return s.saveTask({ ...t, state: a.outcome, result: a.result })
    }
    check(false)
  })
}
export function mcp(s, actor) {
  const server = new McpServer({ name: 'ok-harness', version: pkg.version })
  for (const [name, shape] of Object.entries(schema)) {
    if (
      management.includes(name) &&
      actor !== 'host' &&
      !(actor.startsWith('agent:') && name === 'relay_create_task')
    )
      continue
    server.registerTool(
      name,
      {
        description:
          name.replaceAll('_', ' ') + '. Use a stable key for retries. Thread = task ID. since = last seq.',
        inputSchema: z.object(shape).strict(),
      },
      async (args) => {
        try {
          return { content: [{ type: 'text', text: JSON.stringify(tool(s, actor, name, args)) }] }
        } catch (e) {
          return { isError: true, content: [{ type: 'text', text: e.status ? e.message : '操作失败' }] }
        }
      },
    )
  }
  return server
}
export function relay(s) {
  return createServer(async (req, res) => {
    const fail = (code) => {
      res.writeHead(code)
      res.end()
    }
    if (req.url !== '/mcp') return fail(404)
    if (req.headers.origin) return fail(403)
    if (req.method !== 'POST') return fail(405)
    const token = req.headers.authorization?.match(/^Bearer ([\w-]{40,100})$/)?.[1]
    const actor = token && ['grok', 'claude'].find((id) => s.get('access:' + id) === hash(token))
    if (!actor) return fail(401)
    try {
      let bytes = 0,
        buf = []
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 256000) return fail(413)
        buf.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(buf))
      if (Array.isArray(body)) return fail(400)
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      const server = mcp(s, actor)
      res.on('close', () => server.close().catch(() => {}))
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch {
      if (!res.headersSent) fail(400)
      else res.end()
    }
  })
}
// Mark before sending. A crash never causes an implicit second webhook.
export async function deliver(s, send = fetch) {
  const config = s.get('webhook')
  if (!config) return
  const item = s.tx(() => {
    const r = s.rooms().find((r) => r.waiting.grok?.status === 'queued')
    if (r) {
      r.waiting.grok.status = 'sending'
      s.save(r)
      return { meetingId: r.id, event: r.waiting.grok.event }
    }
    const t = s.list('task:').find((t) => t.kind === 'relay' && t.notice === 'queued')
    if (t) {
      t.notice = 'sending'
      s.saveTask(t)
      return { taskId: t.id, event: t.id }
    }
  })
  if (!item) return
  let status = 'failed'
  try {
    const result = await send(config.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify(item),
      signal: AbortSignal.timeout(10000),
    })
    if (result.status === 200) status = 'accepted'
    await result.body?.cancel()
  } catch {}
  s.tx(() => {
    if (item.meetingId) {
      const r = s.room(item.meetingId)
      if (r.waiting.grok?.event === item.event) {
        r.waiting.grok.status = status
        s.save(r)
      }
    } else {
      const t = s.task(item.taskId)
      t.notice = status
      s.saveTask(t)
    }
  })
}
export async function startRelay(file) {
  const s = database()
  if (process.argv.includes('--stdio')) {
    const actor = process.argv.includes('--host')
      ? 'host'
      : 'agent:' + String(process.argv[process.argv.indexOf('--stdio') + 1] || 'local').replace(/[^\w-]/g, '')
    await mcp(s, actor).connect(new StdioServerTransport())
    return
  }
  const web = relay(s)
  // A service that stops on purpose ends this process first. A lost connection
  // means it crashed.
  if (process.send)
    process.once('disconnect', async () => {
      web.close()
      web.closeAllConnections()
      if (process.argv.includes('--guard')) await revive(file)
      process.exit()
    })
  web.listen(Number(process.env.OKH_RELAY_PORT || 43128), '127.0.0.1', () => process.send?.('ready'))
  setInterval(() => deliver(s).catch(() => {}), 1500).unref()
}
