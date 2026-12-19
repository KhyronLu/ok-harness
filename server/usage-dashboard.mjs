import { check } from './store.mjs'
import { alias, label, usageEvent } from './usage-events.mjs'
import { preferences, setPreferences } from './usage-settings.mjs'
import { powerTools } from './powertools.mjs'
import { claudeArchive } from './claude-history-usage.mjs'
import { codeQuota } from './claude-code.mjs'
import { quotaReader } from './quotas.mjs'

const day = 86400000
const hit = (e) => (e.cached != null && e.input > 0 ? (100 * e.cached) / e.input : null)
const tier = (e) => [e.channel, e.account, e.provider, e.model, e.effort].join('|')

// Adapted from the MIT PowerTools cache anomaly heuristic. Classify with
// the full sequence before any UI filters or pagination, never globally.
export function classify(events) {
  const supported = new Set(events.filter((e) => e.cached > 0).map(tier)),
    histories = new Map()
  for (const e of events) {
    e.hit = hit(e)
    if (!e.session || e.status !== 'success') continue
    const group = [e.channel, e.account, e.session, e.run].join('|')
    if (e.phase === 'compaction') {
      histories.delete(group)
      continue
    }
    if (e.phase === 'checkpoint') continue
    if (!histories.has(group)) histories.set(group, new Map())
    const last = histories.get(group),
      key = tier(e),
      prev = last.get(key)
    if (e.hit == null) {
      last.delete(key)
      continue
    }
    if (prev) {
      const gap = e.at - prev.at
      if (e.input >= 4000 && e.input >= prev.input * 0.6 && gap >= 0 && gap <= 180000) {
        if (prev.cached >= 4000 && prev.hit >= 50) {
          if (e.cached === 0) e.alert = 'cleared'
          else if (prev.hit - e.hit >= 40 && e.hit < 20 && e.cached < prev.cached * 0.5) e.alert = 'dropped'
        } else if (e.cached === 0 && supported.has(key) && (prev.alert || prev.input >= 16000))
          e.alert = 'missed'
      }
      if (e.alert) e.previous = { gap, hit: prev.hit, input: prev.input, cached: prev.cached }
      if (prev.alert) prev.following = { gap, hit: e.hit, cached: e.cached }
    }
    if (e.input >= 2000) last.set(key, e)
  }
  return events
}

// Reference rates, USD per million tokens, from the pinned MIT PowerTools
// pricing table. Match only explicit names, never infer from responseModel.
// Subscriptions, balance and overage charges are not determined by this table.
const reference = {
  'gemini-4-neon': [3, 0.15, 15],
  'gemini-4-carbon': [4, 0.2, 20],
  'gemini-4-argon': [4, 0.2, 20],
  'gemini-4-hydrogen': [1.5, 0.075, 7.5],
  'gemini-helium': [1.5, 0.075, 7.5],
}
function referenceFor(model, at) {
  const k = model
    .replace(/\s*\([^)]*\)\s*$/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
  if (!Object.hasOwn(reference, k)) return null
  if (['gemini-4-argon', 'gemini-4-carbon'].includes(k) && at < Date.UTC(2026, 11, 1)) return [2, 0.1, 10]
  return reference[k]
}
export function costOf(e, rate) {
  const writes = e.written || 0
  if (
    !rate ||
    (writes > 0 && rate.length < 4) ||
    e.input == null ||
    e.output == null ||
    e.cached == null ||
    e.estimatedInput ||
    e.estimatedOutput
  )
    return null
  return (
    ((e.input - e.cached - writes) * rate[0] +
      e.cached * rate[1] +
      e.output * rate[2] +
      writes * (rate[3] || 0)) /
    1000000
  )
}
function setRate(s, { model, rate }) {
  check(
    label(model) &&
      (rate === null ||
        (Array.isArray(rate) &&
          (rate.length === 3 || rate.length === 4) &&
          rate.every((n) => Number.isFinite(n) && n >= 0 && n <= 1e6))),
    '请填写有效的模型和价格',
  )
  const prices = new Map(s.get('usage-prices') || [])
  if (rate === null) prices.delete(model)
  else prices.set(model, rate)
  check(prices.size <= 500, '自定义模型过多')
  s.set('usage-prices', [...prices])
  return { ok: true }
}
const summary = () => ({
  count: 0,
  success: 0,
  error: 0,
  cancelled: 0,
  retries: 0,
  estimated: 0,
  reported: 0,
  measured: 0,
  input: 0,
  cached: 0,
  written: 0,
  cacheable: 0,
  output: 0,
  zero: 0,
  alerts: 0,
  cost: 0,
  priced: 0,
  turns: 0,
})
function include(t, e) {
  t.count++
  if (['success', 'error', 'cancelled'].includes(e.status)) t[e.status]++
  t.retries += e.retries
  if (e.unit === 'turn') t.turns++
  if (e.estimatedInput || e.estimatedOutput) t.estimated++
  if (e.input != null || e.output != null) t.reported++
  t.input += e.input ?? 0
  t.output += e.output ?? 0
  if (e.hit != null) {
    t.measured++
    t.cacheable += e.input
    t.cached += e.cached
    t.written += e.written || 0
    if (!e.cached) t.zero++
  }
  if (e.alert) t.alerts++
  if (e.cost != null) {
    t.cost += e.cost
    t.priced++
  }
  return t
}
const bucket = () => ({ count: 0, tokens: 0, cost: 0, priced: 0, errors: 0, retries: 0 })
function increment(b, e) {
  b.count++
  b.errors += Number(e.status === 'error')
  b.retries += e.retries
  b.tokens += (e.input || 0) + (e.output || 0)
  if (e.cost != null) {
    b.cost += e.cost
    b.priced++
  }
}
const options = (events, k) => [...new Set(events.map((e) => e[k]).filter(Boolean))].sort()
const pageSize = 40
export function summarize(events, filter = {}, now = Date.now()) {
  const period = ['7d', '24h', '30d', 'week', 'all'].includes(filter.period) ? filter.period : '7d'
  if (Number.isSafeInteger(filter.until) && filter.until <= now && filter.until > now - day)
    now = filter.until
  const start =
    period === 'all'
      ? Math.min(events[0]?.at ?? now - 1, now - 1)
      : period === 'week' &&
          Number.isSafeInteger(filter.reset) &&
          filter.reset > now &&
          filter.reset <= now + 7 * day
        ? filter.reset - 7 * day
        : now - ({ '24h': 1, '7d': 7, '30d': 30 }[period] || 7) * day
  const visible = events.filter((e) => e.at >= start && e.at <= now)
  const filters = ['channel', 'account', 'model', 'provider', 'phase', 'session']
  const catalog = Object.fromEntries(filters.map((k) => [k, options(visible, k)]))
  const needle = String(filter.search || '')
    .slice(0, 90)
    .toLowerCase()
    .trim()
  const inScope = visible.filter(
    (e) =>
      filters.every((k) => !filter[k] || filter[k] === e[k]) &&
      (!needle ||
        [e.model, e.actual, e.session, e.provider, e.phase, e.channel]
          .join(' ')
          .toLowerCase()
          .includes(needle)),
  )
  const cells = Array.from({ length: period === '24h' ? 144 : 336 }, bucket)
  const spark = Array.from({ length: 42 }, bucket),
    totals = summary(),
    byModel = new Map()
  const index = (e, n) =>
    Math.max(0, Math.min(n - 1, Math.floor(((e.at - start) / Math.max(1, now - start)) * n)))
  const table = []
  let warnings = 0
  for (const e of inScope) {
    include(totals, e)
    increment(cells[index(e, cells.length)], e)
    increment(spark[index(e, spark.length)], e)
    if (!byModel.has(e.model))
      byModel.set(e.model, { model: e.model, ...summary(), health: Array.from({ length: 36 }, bucket) })
    const m = byModel.get(e.model)
    include(m, e)
    increment(m.health[index(e, 36)], e)
    if (e.status === 'error' || e.retries > 0) warnings++
    if (filter.failures && e.status !== 'error' && !e.retries) continue
    if (filter.status && e.status !== filter.status) continue
    if (
      (filter.cache === 'zero' && e.hit !== 0) ||
      (filter.cache === 'alerts' && !e.alert) ||
      (filter.cache === 'miss' && e.hit != null) ||
      (filter.cache === 'hit' && !(e.hit > 0))
    )
      continue
    if (
      Number.isInteger(filter.cell) &&
      filter.cell >= 0 &&
      filter.cell < cells.length &&
      index(e, cells.length) !== filter.cell
    )
      continue
    table.push(e)
  }
  const pages = Math.max(1, Math.ceil(table.length / pageSize)),
    page = Math.min(pages, Math.max(1, Number.isSafeInteger(filter.page) ? filter.page : 1))
  const models = [...byModel.values()].sort((a, b) => b.input + b.output - a.input - a.output)
  return {
    start,
    end: now,
    totals,
    catalog,
    cells,
    spark,
    models,
    warnings,
    page,
    pages,
    matching: table.length,
    rows: table.reverse().slice((page - 1) * pageSize, page * pageSize),
  }
}

function harnessEvents(s) {
  const events = s.db
    .prepare('SELECT body FROM usage_events ORDER BY seq DESC LIMIT 50000')
    .all()
    .map(({ body }) => JSON.parse(body))
    .reverse()
  const observed = new Set(events.map((r) => r.session))
  // Previous releases kept just the last observed turn per room. Read it
  // in place until a new observation arrives; never reconstruct old calls.
  for (const r of s.rooms()) {
    const u = r.usage
    if (!Number.isSafeInteger(u?.at) || u.preview || observed.has(alias('room', r.id))) continue
    events.push(usageEvent(r, u, { channel: 'legacy', phase: 'legacy' }))
  }
  return events
}
export function dashboard(s, { root, readLimits, claudeHome, readClaudeLimits = codeQuota } = {}) {
  const pt = powerTools(root),
    quota = quotaReader(pt, readLimits),
    archive = claudeArchive(claudeHome || root)
  let pending
  // Explicit request from the limits tab only. No quota polling of a user's
  // Claude account in the background. A failed refresh preserves the timestamp.
  async function claudeLimits(a) {
    const method = s.get('claude-method')
    if (!method) return
    const current = s.get('claude-quota') || {}
    if (
      method !== 'claude.ai' ||
      !a.claude ||
      (current.checkedAt && Date.now() - current.checkedAt < (a.force ? 60000 : 300000))
    )
      return current
    const version = s.get('claude-epoch')
    return (pending ??= Promise.resolve()
      .then(readClaudeLimits)
      .then((windows) => {
        if (!windows?.length) throw Error()
        return { windows, observedAt: Date.now() }
      })
      .catch(() => ({ ...current, issue: 'unavailable' }))
      .then((snapshot) =>
        s.get('claude-epoch') === version && s.get('claude-method') === method
          ? s.set('claude-quota', { ...snapshot, checkedAt: Date.now() })
          : undefined,
      )
      .finally(() => {
        pending = null
      }))
  }
  return async (op, a) => {
    if (op === 'usageQuotas') {
      const [main, claude] = await Promise.all([quota(a.force === true), claudeLimits(a)])
      return { ...main, claude }
    }
    if (op === 'usagePreferences') return setPreferences(s, a)
    if (op === 'usageRate') return setRate(s, a)
    const local = harnessEvents(s),
      ptData = await pt.usage()
    const active = ['harness', 'power', 'claude'].includes(a.dataset)
      ? a.dataset
      : local.some((e) => e.channel !== 'legacy') || !ptData.events.length
        ? 'harness'
        : 'power'
    const archived = active === 'claude' ? await archive() : null
    const events = archived ? archived.events : active === 'power' ? ptData.events : local
    const custom = new Map(s.get('usage-prices') || [])
    const withWrites = new Set(events.filter((e) => e.written != null).map((e) => e.model))
    const rates = Array.from(new Set([...options(events, 'model'), ...custom.keys()])).map((model) => ({
      model,
      writes: withWrites.has(model) || custom.get(model)?.length === 4,
      reference: referenceFor(model, Date.now()),
      custom: custom.get(model),
    }))
    for (const e of events) e.cost = costOf(e, custom.get(e.model) ?? referenceFor(e.model, e.at))
    classify(events.sort((a, b) => a.at - b.at))
    const filter = { ...a }
    if (a.initial && active === 'power' && ptData.latest) {
      const recent = ptData.snapshots.find((x) => x.account === ptData.latest)
      const week = recent?.windows.find(
        (w) => w.window === 'weekly' && w.reset > Date.now() && w.reset <= Date.now() + 7 * day,
      )
      if (events.some((e) => e.account === ptData.latest)) filter.account = ptData.latest
      if (week && filter.account) {
        filter.period = 'week'
        filter.reset = week.reset
      }
    }
    if (a.room && active === 'harness') filter.session = alias('room', a.room)
    return {
      ...summarize(events, filter),
      dataset: active,
      files: ptData.files,
      defaults: {
        dataset: active,
        period: filter.period || '7d',
        account: filter.account,
        reset: filter.reset,
      },
      currentSession: a.room ? alias('room', a.room) : null,
      rates,
      preferences: preferences(s),
      archive: archived ? { files: archived.files, skipped: archived.skipped } : undefined,
      available: { harness: local.length, power: ptData.events.length, claude: archived?.events.length },
      latest: ptData.latest,
    }
  }
}
