import { check, line, hash } from './store.mjs'
import { caps } from './usage-settings.mjs'
import { estimate } from './usage.mjs'
import { limits, prepareContext } from './context.mjs'

const supported = new Set(['codex', 'antigravity', 'dsh', 'workbuddy', 'claude-code', 'claude-history'])

// Split only visible, selected pieces. Count the serialized payload once,
// attributing headers, record wrappers and escaping to the format category.
// Tokenizers can merge across boundaries. Reconcile rounding to that total.
function breakdown(rows, tokens) {
  const result = { user: 0, answers: 0, references: 0, files: 0, memory: 0, format: 0 }
  const sources = []
  for (const row of rows) {
    let at = 0,
      weight = 0
    const kinds = new Set()
    for (const { kind, length } of row.parts) {
      const value = estimate(row.text.slice(at, at + length))
      result[kind] += value
      weight += value
      if (kind !== 'format' && value) kinds.add(kind)
      at += length
    }
    sources.push({ seq: row.seq, weight, kinds: [...kinds], marked: !!row.marked, excerpt: !!row.excerpt })
  }
  const raw = Object.values(result).reduce((t, n) => t + n, 0)
  if (raw > tokens)
    for (const key of Object.keys(result)) result[key] = Math.floor((tokens * result[key]) / raw)
  result.format += tokens - Object.values(result).reduce((t, n) => t + n, 0)
  return {
    parts: result,
    largest: sources.sort((a, b) => b.weight - a.weight).slice(0, 12),
    pinned: sources.filter((x) => x.marked).length,
    excerpts: sources.filter((x) => x.excerpt).length,
  }
}

export function contextInspector(s, e, a) {
  const r = s.room(line(a.id, 100)),
    id = r.members[0],
    group = !!r.group
  const persona = id?.startsWith('local:') && s.get('persona:' + id)?.persona
  check(group || (r.kind === 'chat' && (supported.has(id) || persona)), '当前成员自行管理历史')
  const global = limits(s, r).global
  const native =
    !group &&
    !persona &&
    id !== 'claude-code' &&
    !!r.project &&
    !e.project(r.project)?.localOnly &&
    !r.requestAccess &&
    !a.direct
  const perMessage = group || persona ? 165000 : native || id === 'antigravity' ? 180000 : 420000
  // Submitted only to the loopback service on explicit inspection. No disk
  // or remote model receives draft text. Attachments and images are excluded.
  const query = typeof a.query === 'string' ? a.query.slice(-2400) : ''
  const cap = perMessage - Buffer.byteLength(query)
  const through = s.db.prepare('SELECT max(seq) AS seq FROM msgs WHERE room=?').get(r.id).seq || 0
  const busy = !!(
    r.active ||
    r.queue.length ||
    r.next ||
    r.summarizing ||
    s.get('orca-pending:' + r.id) ||
    r.state === 'closed'
  )
  const revision = () =>
    hash(
      JSON.stringify([
        through,
        r.members,
        r.models,
        r.sessions,
        r.switchFrom,
        r.handoff,
        r.contextPins,
        r.contextSource,
        r.contextLimit,
        r.compaction,
        r.restartContext,
        global,
        native,
        query,
        r.usage?.window,
      ]),
    )
  const action = a.action || 'read'
  if (action !== 'read') {
    check(!busy, '请先等待本轮结束或处理待确认的请求', 409)
    check(a.revision === revision(), '对话或设置已变化，请刷新后重试', 409)
    if (action === 'threshold') {
      check(caps.includes(a.value) && (!global || a.value <= global), '不能超过用量中心设置的上限')
      if (a.value) r.contextLimit = a.value
      else delete r.contextLimit
    } else if (action === 'undo') {
      check(r.compaction, '没有可撤销的压缩')
      if (r.restartContext === 'compact') delete r.restartContext
      else if (r.sessions[id]) r.restartContext = 'restore'
      delete r.compaction
    } else check(action === 'compact', '无效的上下文操作')
  }
  const select = prepareContext(
    s,
    { ...r, review: false },
    Infinity,
    query,
    cap,
    group ? undefined : r.models[id],
    false,
    true,
  )
  function measure(compaction, details) {
    let rows
    const { text, stats } = select(
      compaction,
      details
        ? (chosen) => {
            rows = chosen
          }
        : null,
    )
    const tokens = estimate(text)
    return { tokens, ...stats, ...(details ? breakdown(rows, tokens) : {}) }
  }
  let current = measure(r.compaction, true)
  let proposal
  if (through && current.tokens >= 600 && !busy && (!r.compaction || r.compaction.through < through)) {
    const plan = { through, limit: Math.max(360, Math.floor(current.tokens * 0.5)) }
    const preview = measure(plan, false)
    if (preview.included && preview.tokens > 0 && preview.tokens < current.tokens) {
      proposal = { tokens: preview.tokens, included: preview.included }
      if (action === 'compact') {
        r.compaction = { ...plan, at: Date.now(), from: current.tokens, to: preview.tokens }
        if (r.sessions[id]) r.restartContext = 'compact'
        current = measure(r.compaction, true)
      }
    }
  }
  if (action === 'compact') {
    check(proposal, '当前历史较短，或已压缩到最新消息')
    proposal = null
  }
  if (action !== 'read') s.set('room:' + r.id, r)
  return {
    current,
    proposal,
    revision: revision(),
    busy,
    group,
    ...limits(s, r),
    thresholdOptions: caps.filter((n) => !global || n <= global),
    pinCount: (r.contextPins?.length || 0) + (r.contextSource?.pins?.length || 0),
    compaction: r.compaction,
    native: native && !!r.sessions[id],
    restart: r.restartContext,
    original: id === 'claude-history',
    draft: !!query,
  }
}
