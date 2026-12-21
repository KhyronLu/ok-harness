// Server request IDs belong to one socket. Only a random, one-shot handle and
// display data go to the paired Mac. Never accept a raw RPC result from the UI.
import { check, uid } from './store.mjs'

export const computerUse = (name) => /^(?:computer[-_]use|cua_repl|unified[-_]computer[-_]use)$/i.test(name)
const record = (v) => v && typeof v === 'object' && !Array.isArray(v)
const json = (v) => JSON.stringify(v, null, 2)
const supported = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'mcpServer/elicitation/request',
])

function form(p) {
  const schema = p.requestedSchema
  if (!computerUse(p.serverName) || p.mode !== 'form' || schema?.type !== 'object' || !p.message) return
  const fields = []
  if (!record(schema.properties) || Object.keys(schema.properties).length > 8) return
  for (const [key, field] of Object.entries(schema.properties)) {
    if (!record(field) || !/^[\w.-]{1,80}$/.test(key) || Object.hasOwn(Object.prototype, key)) return
    if (field.oneOf && (!Array.isArray(field.oneOf) || !field.oneOf.every(record))) return
    const options = field.type === 'boolean' ? [true, false] : field.oneOf?.map((o) => o.const) || field.enum
    if (
      !Array.isArray(options) ||
      !options.length ||
      options.length > 20 ||
      (field.type !== 'boolean' && !options.every((v) => typeof v === 'string'))
    )
      return
    fields.push({
      key,
      title: field.title || key,
      description: field.description,
      options: options.map((v, i) => ({
        value: v,
        label: field.oneOf?.[i]?.title || field.enumNames?.[i] || String(v),
      })),
    })
  }
  if (
    schema.required &&
    (!Array.isArray(schema.required) || schema.required.some((key) => !fields.some((f) => f.key === key)))
  )
    return
  return {
    title: 'Computer Use 请求确认',
    detail: p.serverName,
    fields,
    answer(allow, values) {
      if (!allow) return { action: 'decline', content: null }
      const content = Object.fromEntries(
        fields.map(({ key, options }) => {
          check(
            record(values) && Object.hasOwn(values, key) && options.some((o) => o.value === values[key]),
            '请选择授权范围',
          )
          return [key, values[key]]
        }),
      )
      return { action: 'accept', content }
    },
  }
}

function describe(method, p, item) {
  if (method === 'mcpServer/elicitation/request') return form(p)
  if (method === 'item/permissions/requestApproval') {
    if (!record(p.permissions) || !Object.keys(p.permissions).length) return
    return {
      title: '本轮请求额外权限',
      detail: json(p.permissions),
      label: '允许本轮',
      answer: (allow) => ({ permissions: allow ? p.permissions : {}, scope: 'turn' }),
    }
  }
  const decisions = p.availableDecisions
  const answer = (allow) => ({
    decision: allow ? 'accept' : decisions && !decisions.includes('decline') ? 'cancel' : 'decline',
  })
  if (decisions && (!Array.isArray(decisions) || !decisions.includes('accept'))) return
  if (method === 'item/fileChange/requestApproval') {
    if (item?.type !== 'fileChange' || !Array.isArray(item.changes) || !item.changes.length) return
    const files = []
    for (const change of item.changes) {
      if (!change || typeof change.path !== 'string' || !change.path || typeof change.diff !== 'string')
        return
      const kind = change.kind
      const target = kind?.move_path ?? kind?.movePath
      if (target != null && typeof target !== 'string') return
      if (!['add', 'delete', 'update'].includes(kind?.type)) return
      files.push({ path: change.path, action: kind.type, target, diff: change.diff })
    }
    return { title: '允许修改文件？', detail: p.grantRoot ? '请求目录 ' + p.grantRoot : '', files, answer }
  }
  const command = p.command || item?.command
  if (command != null && typeof command !== 'string') return
  if (!command?.trim() && !p.networkApprovalContext) return
  return {
    title: p.networkApprovalContext ? '允许访问网络目标？' : '允许运行命令？',
    detail: [
      command,
      p.networkApprovalContext && json(p.networkApprovalContext),
      p.additionalPermissions && json(p.additionalPermissions),
    ]
      .filter(Boolean)
      .join('\n\n'),
    answer,
  }
}

export function approvals(client, threadId, turnId, cwd, changed, timeout = 300000) {
  const queue = new Map(),
    items = new Map()
  function remove(id) {
    const entry = queue.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    queue.delete(id)
    changed()
  }
  function respond(id, allow, values) {
    const entry = queue.get(id)
    const result = entry.answer(allow, values)
    remove(id)
    client.reply(id, result)
  }
  function request({ id, method, params: p }) {
    // A reused RPC ID cannot safely identify either request.
    if (queue.has(id)) {
      remove(id)
      return client.reply(id)
    }
    if (!supported.has(method) || p?.threadId !== threadId || p.turnId !== turnId || queue.size >= 16)
      return client.reply(id)
    const item = items.get(p.itemId)
    const prompt = describe(method, p, item)
    const reason = p.reason || p.message
    const directory = p.cwd || item?.cwd || cwd
    // Do not let a truncated or malformed prompt authorize a hidden payload.
    if (
      !prompt ||
      typeof prompt.detail !== 'string' ||
      typeof directory !== 'string' ||
      (reason != null && typeof reason !== 'string') ||
      prompt.fields?.some(
        (f) =>
          typeof f.title !== 'string' ||
          (f.description != null && typeof f.description !== 'string') ||
          f.options.some((o) => typeof o.label !== 'string'),
      ) ||
      json(prompt).length + (reason?.length || 0) + directory.length > 100000
    )
      return client.reply(id)
    const { answer, ...display } = prompt
    const view = { ...display, directory, reason, turnId, key: uid() }
    const timer = setTimeout(() => respond(id, false), timeout).unref()
    queue.set(id, { view, answer, timer, itemId: p.itemId })
    changed()
  }
  function event(method, p) {
    if (p.threadId !== threadId) return
    if (method === 'serverRequest/resolved') return remove(p.requestId)
    if (p.turnId !== turnId || !p.item?.id) return
    const item = p.item
    if (method === 'item/started' && ['fileChange', 'commandExecution'].includes(item.type)) {
      items.set(item.id, item)
    }
    if (method === 'item/completed') {
      items.delete(item.id)
      for (const [id, entry] of queue) if (entry.itemId === item.id) remove(id)
    }
  }
  function decide({ key, turn, allow, values }) {
    const first = queue.entries().next().value
    check(
      first && turn === turnId && first[1].view.key === key && typeof allow === 'boolean',
      '审批已失效，请查看当前任务',
      409,
    )
    respond(first[0], allow, values)
  }
  function dispose() {
    for (const id of queue.keys()) remove(id)
    items.clear()
  }
  return { request, event, decide, dispose, current: () => queue.values().next().value?.view }
}
