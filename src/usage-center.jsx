import React, { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeftRight,
  ArrowUpRight,
  ChartNoAxesCombined,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  CircleAlert,
  Clock3,
  Coins,
  Database,
  Gauge,
  Layers3,
  RefreshCw,
  Search,
  SlidersHorizontal,
  ShieldCheck,
  X,
} from 'lucide-react'
import { api, Button } from './common'
import './usage-center.css'

const tabs = ['概览', '请求事件', '错误事件', '额度', '价格', '设置']
const channels = {
  claudeDesktop: 'Claude Desktop',
  subagent: '子 Agent',
  app: 'App',
  cli: 'CLI',
  direct: '直连',
  history: '历史渠道',
  desktop: '桌面 Bot',
  legacy: '旧版快照',
}
const phases = {
  chat: '对话',
  meeting: '会议',
  answers: '独立方案',
  review: '交叉互评',
  synthesis: '汇总方案',
  group: '群聊',
  digest: '任务汇总',
  minutes: '会议纪要',
  plan: '任务拆分',
  compaction: '压缩',
  checkpoint: '检查点',
  legacy: '旧版快照',
}
const failures = {
  limit: '额度或限流',
  access: '登录或权限',
  timeout: '超时',
  network: '网络或连接',
  service: '服务端错误',
  other: '未分类',
}
const statuses = { success: '成功', error: '错误', cancelled: '停止', unknown: '未知' }
const alerts = { cleared: '缓存归零', dropped: '命中骤降', missed: '连续零读取' }
const fmt = (n) => (n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 1 }))
const compact = (n) =>
  n == null
    ? '—'
    : n >= 1e9
      ? fmt2(n / 1e9) + 'B'
      : n >= 1e6
        ? fmt2(n / 1e6) + 'M'
        : n >= 1000
          ? fmt2(n / 1000) + 'K'
          : String(n)
const fmt2 = (n) => Number(n.toFixed(2))
const pct = (n) => (n == null ? '—' : n.toFixed(1) + '%')
const percent = (n, d) => (d ? pct((100 * n) / d) : '—')
const sec = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(1) + 's')
const cost = (n) =>
  n == null ? '—' : n > 0 && n < 0.0001 ? '< $0.0001' : '$' + n.toFixed(n >= 1 || n === 0 ? 2 : 4)
const pad = (n) => String(n).padStart(2, '0')
function time(at, seconds = false) {
  if (!at) return '—'
  const d = new Date(at)
  return (
    pad(d.getMonth() + 1) +
    '/' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes()) +
    (seconds ? ':' + pad(d.getSeconds()) : '')
  )
}
function countdown(reset, now) {
  if (!reset) return '未提供重置时间'
  if (reset <= now) return '已到重置时间，待更新'
  const s = Math.ceil((reset - now) / 1000),
    h = Math.floor(s / 3600),
    m = Math.floor(s / 60) % 60
  return (
    '还剩 ' +
    (h >= 24
      ? Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 小时 ' + m + ' 分'
      : (h ? h + ' 小时 ' : '') + m + ' 分 ' + pad(s % 60) + ' 秒')
  )
}
function Options({ items, value = '', label, onChange, all = true, display = {} }) {
  return (
    <div className="uc-select">
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {all && <option value="">{label}</option>}
        {items.map((k) => (
          <option key={k} value={k}>
            {Object.hasOwn(display, k) ? display[k] : k}
          </option>
        ))}
        {value && !items.includes(value) && <option value={value}>{display[value] || value}</option>}
      </select>
      <ChevronDown size={14} />
    </div>
  )
}
function Spark({ data, field }) {
  const max = Math.max(...data.map((v) => v[field]), 0.001)
  const path = data
    .map(
      (b, i) =>
        (i ? 'L' : 'M') +
        ((i * 260) / (data.length - 1)).toFixed(1) +
        ' ' +
        (46 - (b[field] / max) * 42).toFixed(1),
    )
    .join(' ')
  return (
    <svg className="uc-spark" aria-hidden viewBox="0 0 260 48" preserveAspectRatio="none">
      <path d={path + ' L260 48 H0 Z'} fill="currentColor" opacity=".095" />
      <path
        vectorEffect="non-scaling-stroke"
        d={path}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  )
}
function Panel({ label, icon: Icon, value, children, spark, field, click, hint }) {
  return (
    <button type="button" className="uc-kpi" onClick={click} title={hint}>
      <span className="uc-klabel">
        {label}
        <span>
          <Icon size={18} />
        </span>
      </span>
      <strong>{value}</strong>
      <span className="uc-detail">{children}</span>
      <Spark data={spark} field={field} />
    </button>
  )
}
function Scale({ data, open }) {
  const [field, select] = useState('tokens'),
    [hover, focus] = useState(null)
  const max = Math.max(...data.cells.map((b) => b[field]), 1e-7)
  const dt = (data.end - data.start) / data.cells.length
  function tooltip(i) {
    const b = data.cells[i]
    return (
      time(data.start + dt * i) +
      ' – ' +
      time(data.start + dt * (i + 1)) +
      ' · ' +
      fmt(b.count) +
      ' 次 · ' +
      compact(b.tokens) +
      ' tok · ' +
      (b.priced ? cost(b.cost) : '未定价')
    )
  }
  const label = { tokens: 'Token', count: '请求', cost: '费用' }
  return (
    <div className="uc-card uc-heat">
      <div className="uc-row">
        <strong>用量热力图</strong>
        <div className="uc-switch">
          {Object.entries(label).map(([k, v]) => (
            <button type="button" key={k} aria-pressed={k === field} onClick={() => select(k)}>
              {v}
            </button>
          ))}
        </div>
      </div>
      <div
        className="uc-cells"
        style={{ '--rows': data.cells.length === 144 ? 6 : 7 }}
        onMouseLeave={() => focus(null)}
      >
        {data.cells.map((b, i) => {
          const tone = b[field] > 0 ? 1 + Math.floor(4 * Math.sqrt(b[field] / max)) : 0
          return (
            <button
              key={i}
              className={'level' + tone}
              aria-label={tooltip(i)}
              title={tooltip(i)}
              onMouseEnter={() => focus(i)}
              onFocus={() => focus(i)}
              onBlur={() => focus(null)}
              tabIndex={-1}
              onClick={() => open(1, { cell: i })}
            />
          )
        })}
      </div>
      <div className="uc-axis">
        {hover != null && data.cells[hover] ? (
          <span>{tooltip(hover)}</span>
        ) : (
          [0, 0.25, 0.5, 0.75, 1].map((p) => (
            <span key={p}>
              {time(data.start + (data.end - data.start) * p).slice(
                0,
                data.end - data.start <= 86400000 ? 11 : 5,
              )}
            </span>
          ))
        )}
      </div>
    </div>
  )
}
function Overview({ data, open }) {
  const { totals: t, spark, models } = data
  const [expanded, toggle] = useState(false)
  return (
    <>
      <div className="uc-metrics">
        <Panel
          label={t.turns ? '请求与整轮记录' : '请求次数'}
          icon={ArrowLeftRight}
          value={fmt(t.count)}
          spark={spark}
          field="count"
          click={() => open(1)}
        >
          <span>
            <em className="uc-good">● {fmt(t.success)} 成功</em>　
            <em className={t.error ? 'uc-bad' : ''}>● {fmt(t.error)} 错误</em>
            {t.cancelled ? '　' + fmt(t.cancelled) + ' 停止' : ''}
          </span>
          <span>
            {t.count - t.success - t.error - t.cancelled > 0
              ? fmt(t.count - t.success - t.error - t.cancelled) + ' 条结果未确认'
              : fmt(t.retries) + ' 次重试'}
            {t.turns ? ' · ' + fmt(t.turns) + ' 条整轮' : ''}
          </span>
        </Panel>
        <Panel
          label="累计 Token"
          icon={Layers3}
          value={(t.estimated ? '≈ ' : '') + compact(t.reported ? t.input + t.output : null)}
          spark={spark}
          field="tokens"
          click={() => open(1)}
          hint={'输入含缓存 · ' + fmt(t.input) + ' 输入 / ' + fmt(t.output) + ' 输出'}
        >
          <span>
            {compact(t.input)} 输入 / {compact(t.output)} 输出
          </span>
          <span>
            缓存命中 <b className="uc-good">{percent(t.cached, t.cacheable)}</b>{' '}
            {t.measured ? '(' + compact(t.cached) + ')' : ''}
          </span>
        </Panel>
        <Panel
          label="估算费用"
          icon={Coins}
          value={t.priced ? cost(t.cost) : '—'}
          spark={spark}
          field="cost"
          click={() => open(4)}
        >
          <span>{t.priced ? '单次均价 ' + cost(t.cost / t.priced) : '可设置模型单价'}</span>
          <span>
            已定价 {fmt(t.priced)} / {fmt(t.count)} 次 · 非账单
          </span>
        </Panel>
      </div>
      <div className="uc-cache-row">
        <span>
          <Database size={15} />
          缓存统计覆盖 {fmt(t.measured)} / {fmt(t.count)} 条
          {t.written > 0 ? ' · 写入 ' + compact(t.written) : ''}
          {t.estimated ? ' · ' + t.estimated + ' 条含估算' : ''}
        </span>
        <button onClick={() => open(1, { cache: 'zero' })}>
          零读取 {fmt(t.zero)}
          <ChevronRight size={14} />
        </button>
        <button onClick={() => open(1, { cache: 'alerts' })} className={t.alerts ? 'uc-bad' : ''}>
          缓存异常 {fmt(t.alerts)}
          <ChevronRight size={14} />
        </button>
      </div>
      <Scale data={data} open={open} />
      <div className="uc-card">
        <div className="uc-row">
          <strong>模型健康时间线</strong>
          <span>{percent(t.success, t.count)} 成功</span>
        </div>
        {models.slice(0, expanded ? models.length : 5).map((m) => (
          <button key={m.model} className="uc-health" onClick={() => open(1, { model: m.model })}>
            <span title={m.model}>{m.model}</span>
            <span className="uc-bars">
              {m.health.map((v, i) => (
                <span
                  key={i}
                  title={
                    time(data.start + ((data.end - data.start) * i) / 36) +
                    ' · ' +
                    v.count +
                    ' 次 · ' +
                    v.errors +
                    ' 错误 · ' +
                    v.retries +
                    ' 重试'
                  }
                  className={!v.count ? '' : v.errors ? 'failed' : v.retries ? 'retried' : 'healthy'}
                />
              ))}
            </span>
            <span>{percent(m.success, m.count)}</span>
          </button>
        ))}
        {models.length > 5 && (
          <Button className="uc-link" onClick={() => toggle(!expanded)}>
            {expanded ? '收起' : '展开全部 ' + models.length + ' 个模型'}
          </Button>
        )}
      </div>
      <div className="uc-break">
        {['Token', '费用'].map((name, i) => (
          <div className="uc-card" key={name}>
            <div className="uc-row">
              <strong>{name} 分布</strong>
            </div>
            {i && !t.priced ? (
              <span>暂无可计价的记录</span>
            ) : (
              models
                .filter((m) => !i || m.priced)
                .slice(0, 8)
                .map((m) => {
                  const n = i ? m.cost : m.input + m.output,
                    total = i ? t.cost : t.input + t.output
                  return (
                    <button className="uc-share" key={m.model} onClick={() => open(1, { model: m.model })}>
                      <span>{m.model}</span>
                      <b>{i ? cost(n) : compact(n)}</b>
                      <span>
                        <span style={{ width: (total ? (100 * n) / total : 0) + '%' }} />
                      </span>
                    </button>
                  )
                })
            )}
          </div>
        ))}
      </div>
    </>
  )
}

function EventInfo({ e, filter }) {
  const fields = [
    ['来源', e.provider + ' · ' + channels[e.channel]],
    ['统计粒度', e.unit === 'turn' ? '整轮' : '单次请求'],
    ['输入合计', fmt(e.input)],
    ['其中缓存读取', fmt(e.cached)],
    ...(e.written != null
      ? [
          ['其中缓存写入', fmt(e.written)],
          ['其他输入', fmt(e.input - e.cached - e.written)],
        ]
      : []),
    ['输出', fmt(e.output)],
    ['其中推理', fmt(e.reasoning)],
    ['首段延迟', sec(e.ttftMs)],
    ['用时', sec(e.durationMs)],
    ['整轮均速', e.wholeTps != null ? fmt(e.wholeTps) + ' tok/s' : '—'],
    ['重试', e.retries + ' 次'],
    ['环节', phases[e.phase] || '对话'],
    ['统计来源', e.source === 'estimate' ? '可见文本估算' : e.source],
  ]
  return (
    <div className="uc-event-info">
      {e.failure && (
        <p className="uc-warn">
          <CircleAlert size={15} />
          {e.retries ? '重试' : '失败'}类别 · {failures[e.failure]}。按可用状态归类，未保存错误原文。
        </p>
      )}
      {e.alert && (
        <p className="uc-bad">
          <CircleAlert size={15} />
          {alerts[e.alert]}　距上次 {sec(e.previous.gap)}，命中率从 {pct(e.previous.hit)} 降至 {pct(e.hit)}。
          {e.following ? '下次间隔 ' + sec(e.following.gap) + '，命中率 ' + pct(e.following.hit) + '。' : ''}
        </p>
      )}
      <div>
        {fields.map(([key, v]) => (
          <span key={key}>
            {key}
            <b>{v}</b>
          </span>
        ))}
      </div>
      {e.hit === 0 && (
        <p>
          {['PowerTools', 'Antigravity CLI'].includes(e.source)
            ? 'Antigravity 的用量字段省略时，PowerTools 也按零读取统计。'
            : '本次记录的缓存读取为零。'}
          {e.alert ? '短时间内同会话、同模型与档位出现波动。' : '没有匹配到短时间内的异常下降。'}
          仅凭记录无法确定原因和实际扣费。
        </p>
      )}
      {e.hit == null && <p>未获得可比较的缓存数据，本次不参与命中率计算。</p>}
      {e.unit === 'turn' && <p>此通道按整轮记录，可能包括多次模型调用。≈ 仅按可见文本估算。</p>}
      {e.session && (
        <Button className="uc-link" onClick={() => filter(e.session)}>
          只看会话 {e.session} <ArrowUpRight size={14} />
        </Button>
      )}
    </div>
  )
}
function Events({ data, f, update, open, tab }) {
  const [selected, select] = useState(null)
  const at = data.start + ((data.end - data.start) * (f.cell || 0)) / data.cells.length
  return (
    <>
      <div className="uc-row uc-list-top">
        <span>
          {f.cell != null ? (
            <button onClick={() => update({ cell: null })}>
              {time(at)} 起的时段 <X size={13} />
            </button>
          ) : null}
          共 {fmt(data.matching)} 条{tab === 2 ? '，含成功前的重试' : ''}
        </span>
        <span>输入列显示未命中部分{data.totals.written > 0 ? '（含缓存写入）' : ''}，≈ 为估算</span>
      </div>
      <div className="uc-ledger">
        <table>
          <thead>
            <tr>
              {[
                '时间',
                '模型',
                '结果',
                '速度 / 首段',
                '输入',
                '缓存读取',
                '缓存命中率',
                '输出',
                '估算费用',
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((e, i) => {
              const key = [e.at, e.session, e.step, i].join('-'),
                active = selected === key
              const toggle = () => select(active ? null : key)
              return (
                <React.Fragment key={key}>
                  <tr
                    className={'uc-entry ' + (e.alert ? 'uc-alert ' : '') + (active ? 'uc-selected' : '')}
                    onClick={toggle}
                  >
                    <td>
                      <button
                        type="button"
                        aria-expanded={active}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          toggle()
                        }}
                      >
                        <ChevronRight size={12} />
                        {time(e.at, true)}
                      </button>
                      <small>
                        {e.session ? '#' + e.session : '—'}
                        {e.step != null ? ' · ' + e.step : ''}
                      </small>
                    </td>
                    <td>
                      <b title={e.model}>
                        {e.model}
                        {e.effort ? ' · ' + e.effort : ''}
                      </b>
                      <small>
                        <span>{channels[e.channel]}</span>
                        {e.actual && e.actual !== e.model
                          ? ' ↳ ' + e.actual
                          : ' ' + e.provider + ' · ' + (phases[e.phase] || '对话')}
                        {e.unit === 'turn' ? ' · 整轮' : ''}
                      </small>
                    </td>
                    <td>
                      <span
                        className={e.status === 'success' ? 'uc-good' : e.status === 'error' ? 'uc-bad' : ''}
                      >
                        ● {statuses[e.status]}
                      </span>
                      {e.retries > 0 && <small className="uc-warn">重试 {e.retries}</small>}
                    </td>
                    <td>
                      {e.tps == null ? '—' : (e.estimatedOutput ? '≈' : '') + fmt(e.tps) + ' tok/s'}
                      <small>
                        {e.ttftMs != null
                          ? sec(e.ttftMs)
                          : e.durationMs != null
                            ? '总 ' + sec(e.durationMs)
                            : '—'}
                      </small>
                    </td>
                    <td title={e.cached == null ? '缓存未上报，显示总输入' : fmt(e.input - e.cached)}>
                      {e.estimatedInput ? '≈' : ''}
                      {compact(e.input == null ? null : e.input - (e.cached || 0))}
                      {e.cached == null && e.input != null ? <small>含缓存</small> : null}
                    </td>
                    <td title={fmt(e.cached)}>{compact(e.cached)}</td>
                    <td>
                      <b className={e.alert ? 'uc-bad' : e.hit >= 80 ? 'uc-good' : ''}>{pct(e.hit)}</b>
                      {e.alert ? (
                        <small className="uc-flag">缓存异常</small>
                      ) : e.hit == null ? (
                        <small>未上报</small>
                      ) : null}
                    </td>
                    <td title={fmt(e.output)}>
                      {e.estimatedOutput ? '≈' : ''}
                      {compact(e.output)}
                    </td>
                    <td>{cost(e.cost)}</td>
                  </tr>
                  {active && (
                    <tr>
                      <td colSpan={9}>
                        <EventInfo e={e} filter={(session) => open(1, { session })} />
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              )
            })}
          </tbody>
        </table>
        {!data.rows.length && (
          <div className="uc-empty">{tab === 2 ? '该范围内没有错误或重试' : '没有匹配的请求'}</div>
        )}
      </div>
      <div className="uc-pages">
        <button aria-label="上一页" disabled={data.page <= 1} onClick={() => update({ page: data.page - 1 })}>
          <ChevronLeft size={17} />
        </button>
        <span>
          {data.page} / {data.pages}
        </span>
        <button
          aria-label="下一页"
          disabled={data.page >= data.pages}
          onClick={() => update({ page: data.page + 1 })}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </>
  )
}
function Buckets({ title, source, snapshot, now }) {
  const stale = snapshot?.issue || now - snapshot?.observedAt > 15 * 60000
  return (
    <div className="uc-card">
      <div className="uc-row">
        <strong>{title}</strong>
        <span className={stale ? 'uc-warn' : ''}>
          {snapshot?.observedAt ? (stale ? '上次快照 ' : '更新于 ') + time(snapshot.observedAt, true) : ''}
        </span>
      </div>
      {snapshot?.windows?.length ? (
        <div className="uc-windows">
          {snapshot.windows.map((q, i) => {
            const expired = q.reset != null && q.reset <= now
            const usable = q.remaining != null && !expired
            const level = q.remaining <= 10 ? 'uc-bad' : q.remaining <= 30 ? 'uc-warn' : 'uc-good'
            return (
              <div key={i}>
                <div className="uc-row">
                  <b>
                    {q.group} ·{' '}
                    {q.window === 'weekly'
                      ? '每周'
                      : q.window.replace(/^(\d+)h$/, '$1 小时').replace(/^(\d+)m$/, '$1 分钟')}
                  </b>
                  <b className={usable ? level : ''}>{usable ? fmt(q.remaining) + '% 剩余' : '—'}</b>
                </div>
                <span className="uc-meter">
                  <span className={level} style={{ width: usable ? q.remaining + '%' : '0' }} />
                </span>
                <div className="uc-row">
                  <span>
                    <Clock3 size={14} />
                    {countdown(q.reset, now)}
                  </span>
                  <span>{q.reset ? time(q.reset) + ' 重置' : ''}</span>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <p>未获取到额度。{source}</p>
      )}
      {snapshot?.windows?.length > 0 && (
        <p>
          {snapshot.issue ? '上次刷新失败。' : ''}
          {source}
        </p>
      )}
    </div>
  )
}
function Quotas({ q }) {
  const [now, set] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <>
      <Buckets
        now={now}
        title="Codex"
        snapshot={q.codex}
        source="通过本机 Codex 读取当前登录的额度，窗口以服务返回为准。"
      />
      {q.claude && (
        <Buckets
          now={now}
          title="Claude Code"
          snapshot={q.claude}
          source="读取本人 CLI 的订阅窗口。仅在打开额度或手动刷新时查询，未上报的额度保留为空。"
        />
      )}
      {q.snapshots.length ? (
        q.snapshots.map((s, i) => (
          <Buckets
            key={i}
            now={now}
            title={
              'Antigravity · ' + (s.account || '未识别账号') + (s.account === q.latest ? ' · 最近活跃' : '')
            }
            snapshot={s}
            source="读取 PowerTools 保存的本机快照。快照超过 15 分钟会标为旧值，计时结束后等待新数据。"
          />
        ))
      ) : (
        <Buckets
          title="Antigravity"
          now={now}
          source={
            q.issue === 'unreadable'
              ? 'PowerTools 快照不可读。'
              : '请在已启用 PowerTools 的 Antigravity 中刷新额度。'
          }
        />
      )}
      <div className="uc-note">
        <ShieldCheck size={16} />
        未返回的额度不作推算。当前未接入 DeepSeek、WorkBuddy 和其他 Bot 的剩余额度。
      </div>
    </>
  )
}

function Prices({ data, save }) {
  const [edit, set] = useState('')
  const [values, change] = useState([])
  const writes = data.rates.some((r) => r.writes)
  const fields = ['输入', '缓存读取', '输出', ...(writes ? ['缓存写入'] : [])]
  return (
    <div className="uc-card">
      <div className="uc-row">
        <strong>模型单价</strong>
        <span>每百万 Token · 美元</span>
      </div>
      <p>
        费用按各项单价分别估算。{writes ? '输入与写入分开计价。多种缓存时长可填写平均写入价。' : ''}参考价来自
        PowerTools，不能代表订阅扣费。数据不全时显示「—」。自定义单价仅保存在此设备，修改后会重算该模型的所有历史记录。
      </p>
      <div className="uc-ledger uc-rates">
        <table>
          <thead>
            <tr>
              {['模型', ...fields, '价格来源', ''].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rates.map((r) => (
              <tr key={r.model}>
                <td>{r.model}</td>
                {fields.map((k, i) => (
                  <td key={k}>
                    {i === 3 && !r.writes ? (
                      '—'
                    ) : edit === r.model ? (
                      <input
                        type="number"
                        aria-label={k + '单价'}
                        value={values[i]}
                        min={0}
                        max={1000000}
                        step="any"
                        onChange={(e) => change(values.map((v, j) => (i === j ? e.target.value : v)))}
                      />
                    ) : (
                      ((r.custom || r.reference)?.[i] ?? '—')
                    )}
                  </td>
                ))}
                <td>{r.custom ? '自定义' : r.reference ? 'PowerTools' : '未定价'}</td>
                <td>
                  {edit === r.model ? (
                    <>
                      <button type="button" onClick={() => set('')}>
                        取消
                      </button>
                      <button
                        type="button"
                        className="uc-link"
                        disabled={values.some(
                          (v) => v === '' || !Number.isFinite(+v) || +v < 0 || +v > 1000000,
                        )}
                        onClick={async () => {
                          if (await save('usageRate', { model: r.model, rate: values.map(Number) })) set('')
                        }}
                      >
                        保存
                      </button>
                    </>
                  ) : (
                    <>
                      {r.custom && (
                        <button onClick={() => save('usageRate', { model: r.model, rate: null })}>
                          还原
                        </button>
                      )}
                      <button
                        type="button"
                        className="uc-link"
                        onClick={() => {
                          set(r.model)
                          change(
                            fields
                              .slice(0, r.writes ? 4 : 3)
                              .map((_, i) => (r.custom || r.reference)?.[i] ?? ''),
                          )
                        }}
                      >
                        编辑
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!data.rates.length && <p>产生用量记录后可设置对应模型的价格。</p>}
    </div>
  )
}
function Settings({ data, save }) {
  const [value, choose] = useState(data.preferences)
  const options = ['0', '4000', '8000', '12000', '24000', '48000']
  const display = Object.fromEntries(
    options.map((n) => [n, n === '0' ? '按模型和通道上限' : fmt(+n) + ' tok']),
  )
  return (
    <>
      <div className="uc-card">
        <div className="uc-row">
          <strong>每次携带的历史</strong>
          <button className="uc-link" onClick={() => choose({ chat: 0, group: 12000 })}>
            恢复默认值
          </button>
        </div>
        <p>
          仅限制 Harness
          拼入的历史文本。当前问题和新附件完整发送，标为重点的内容优先保留。工具、图片、系统提示和模型原生会话另计。
        </p>
        {[
          ['chat', '单聊与接续', '适用于直连和跨成员接续。原生会话继续使用已有上下文。'],
          ['group', '群聊与互评', '两名成员讨论出方案最多发起 5 次调用。只需一人回答时可使用 @。'],
        ].map(([k, name, detail]) => (
          <div className="uc-row uc-setting" key={k}>
            <div>
              <b>{name}</b>
              <p>{detail}</p>
            </div>
            <Options
              label={name}
              all={false}
              items={options}
              value={String(value[k])}
              display={display}
              onChange={(n) => choose({ ...value, [k]: +n })}
            />
          </div>
        ))}
        <button
          className="primary"
          onClick={() => save('usagePreferences', value)}
          disabled={value.chat === data.preferences.chat && value.group === data.preferences.group}
        >
          <Check size={15} />
          保存历史设置
        </button>
      </div>
      <div className="uc-card">
        <div className="uc-row">
          <strong>数据来源</strong>
          <ShieldCheck size={17} />
        </div>
        <p>
          仅本机已配对的窗口可打开用量中心。Harness 保留最近约 5
          万条用量记录，不记录请求正文、密钥和错误原文。旧版每个会话至多保留最近一轮。
        </p>
        <p>
          PowerTools 存档单独统计，按请求 ID 去重。CLI 可能包含从 Harness 发起的请求，两个来源不相加。与
          PowerTools 一样，App 和 CLI 未记录明确账号时按本机账号切换时间推定。
        </p>
        {data.files.map((f) => (
          <div className="uc-row uc-setting" key={f.channel}>
            <b>PowerTools · {channels[f.channel]}</b>
            <span>
              {f.issue
                ? f.issue === 'missing'
                  ? '未找到存档'
                  : '暂时无法读取'
                : fmt(f.count) + ' 条 · ' + time(f.updated, true)}
            </span>
          </div>
        ))}
        <p>
          Claude 历史单列本机 Code 和 Desktop
          的请求，仅在选中时读取。优先保留同一请求的完整计数，副本不重复计费。订阅百分比来自官方窗口，不能用历史
          Token 倒推。
        </p>
        <p>
          命中率按所有可统计记录的缓存读取量除以总输入量。缓存异常会对比三分钟内同会话、同模型档位的大输入请求。首次零读取不单独报警。
        </p>
      </div>
    </>
  )
}
function Filters({ data, f, update, tab, week, reset, room, open }) {
  const options = (name, k, items = data.catalog[k], display = {}) => (
    <Options
      key={k}
      label={name}
      value={k === 'session' && f.room ? data.currentSession : f[k]}
      items={items}
      display={display}
      onChange={(v) => update({ [k]: v, ...(k === 'session' ? { room: '' } : {}) })}
    />
  )
  return (
    <div className="uc-filters">
      <Options
        all={false}
        label="数据来源"
        items={['harness', 'power', 'claude']}
        value={data.dataset}
        display={{ harness: 'OK Harness', power: 'Antigravity · PowerTools', claude: 'Claude · 本机历史' }}
        onChange={(v) => reset(v, true)}
      />
      {tab < 3 && (
        <>
          <Options
            all={false}
            label="时间范围"
            items={[...(week ? ['week'] : []), '24h', '7d', '30d', 'all']}
            display={{
              week: '本轮周额度',
              '24h': '近 24 小时',
              '7d': '最近 7 天',
              '30d': '最近 30 天',
              all: '全部时间',
            }}
            value={f.period}
            onChange={(v) => update({ period: v, cell: null })}
          />
          {data.dataset === 'power'
            ? options(
                '全部账号',
                'account',
                undefined,
                Object.fromEntries(
                  data.catalog.account.map((k) => [
                    k,
                    '账号 ' + k + (k === data.latest ? ' · 最近活跃' : ''),
                  ]),
                ),
              )
            : options('全部成员', 'provider')}
          {options('全部来源', 'channel', undefined, channels)}
          {tab === 0 ? (
            <button className="uc-range" onClick={() => open(3)}>
              {time(data.start)} – 现在{f.period === 'week' ? ' · ' + time(week) + ' 重置' : ''}
              <ChevronRight size={13} />
            </button>
          ) : (
            <>
              {options('全部模型', 'model')}
              {data.dataset === 'harness' && options('全部环节', 'phase', undefined, phases)}
              {options('全部会话', 'session')}
              {options('全部结果', 'status', Object.keys(statuses), statuses)}
              {options('全部缓存', 'cache', ['alerts', 'zero', 'hit', 'miss'], {
                alerts: '缓存异常',
                zero: '零读取',
                hit: '有命中',
                miss: '未上报',
              })}
              <div className="uc-search">
                <Search size={15} />
                <input
                  aria-label="搜索事件"
                  placeholder="搜索模型或会话"
                  value={f.search || ''}
                  onChange={(e) => update({ search: e.target.value })}
                />
              </div>
              {room && data.dataset === 'harness' && (
                <button className="uc-link" onClick={() => update({ room: f.room ? '' : room, session: '' })}>
                  {f.room ? '清除当前会话' : '只看当前对话'}
                </button>
              )}
            </>
          )}
          {Object.keys(f).some(
            (k) =>
              !['dataset', 'period', 'page', 'reset', 'initial'].includes(k) && f[k] != null && f[k] !== '',
          ) && (
            <button className="uc-link" onClick={() => reset(data.dataset)}>
              清空筛选
            </button>
          )}
        </>
      )}
    </div>
  )
}

export function UsageCenter({ close, room, initialRoom }) {
  const ref = useRef(),
    scroll = useRef()
  const [tab, pick] = useState(initialRoom ? 1 : 0)
  const [until, asOf] = useState(Date.now)
  const [f, set] = useState(() =>
    initialRoom
      ? { period: 'all', dataset: 'harness', room: initialRoom }
      : { period: '7d', initial: true, dataset: localStorage.usageDataset || 'auto' },
  )
  const [revision, reload] = useState(0),
    [data, put] = useState(null),
    [q, quota] = useState(null)
  const [error, fail] = useState(''),
    [notice, notify] = useState(''),
    [busy, loading] = useState(false)
  const dataset = f.dataset === 'auto' ? data?.dataset : f.dataset
  const active = q?.snapshots.find((s) => s.account === (f.account || q.latest))
  const pool = dataset === 'power' ? active : dataset === 'claude' ? q?.claude : q?.codex
  const week =
    pool?.windows?.find((w) => w.window === 'weekly' && w.reset > Date.now())?.reset ||
    (!q ? f.reset : undefined)
  const resetAt = f.period === 'week' ? week : undefined
  useEffect(() => {
    if (q && f.period === 'week' && !week) update({ period: '7d', cell: null })
  }, [q, f.period, week])
  useEffect(() => {
    const d = ref.current
    d.showModal()
    return () => d.close()
  }, [])
  useEffect(() => {
    let disposed = false
    const read = (manual = false) =>
      api('usageQuotas', { force: manual && revision > 0, claude: manual && tab === 3 })
        .then((x) => {
          if (!disposed) quota(x)
        })
        .catch(() => {
          if (!disposed) quota({ snapshots: [], issue: 'unreadable' })
        })
    read(true)
    const timer = setInterval(() => {
      if (!document.hidden && tab === 3) read()
    }, 60000)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [revision, tab === 3])
  useEffect(() => {
    let disposed = false
    loading(true)
    const id = setTimeout(
      () => {
        api('usageDashboard', { ...f, until, reset: resetAt, failures: tab === 2 })
          .then((result) => {
            if (disposed) return
            put(result)
            if (f.initial) set(result.defaults)
            fail('')
          })
          .catch((e) => {
            if (!disposed) fail(e.message)
          })
          .finally(() => {
            if (!disposed) loading(false)
          })
      },
      f.search ? 180 : 0,
    )
    return () => {
      disposed = true
      clearTimeout(id)
    }
  }, [revision, f, tab, resetAt, until])
  useEffect(() => {
    scroll.current?.scrollTo(0, 0)
  }, [tab, f.page])
  function update(patch) {
    set((prev) => ({ ...prev, page: 1, ...patch }))
  }
  function reset(dataset, initial = false) {
    localStorage.usageDataset = dataset
    set({ period: '7d', dataset, initial: (initial && dataset === 'power') || undefined })
  }
  function open(index, extra = {}) {
    notify('')
    if (index !== tab || Object.keys(extra).length) {
      const { period, account, channel, provider } = f
      set({ period, dataset, account, channel, provider, ...extra })
    }
    pick(index)
  }
  async function save(op, payload) {
    try {
      await api(op, payload)
      notify(op === 'usageRate' ? '价格已更新' : '设置已保存，将在下次组装历史时生效')
      reload((i) => i + 1)
      return true
    } catch (e) {
      fail(e.message)
      return false
    }
  }
  return (
    <dialog
      ref={ref}
      aria-label="用量中心"
      className="usage-center"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="uc-body">
        <div className="uc-head">
          <div className="uc-title">
            <span>
              <SlidersHorizontal size={20} />
            </span>
            PowerTools
          </div>
          <div className="uc-switch uc-tabs">
            {tabs.map((k, i) => (
              <button key={k} aria-pressed={tab === i} onClick={() => open(i)}>
                {k}
              </button>
            ))}
          </div>
          <Button
            icon={RefreshCw}
            title="刷新用量和额度"
            className={busy ? 'uc-spin' : ''}
            onClick={() => {
              notify('')
              asOf(Date.now())
              reload((i) => i + 1)
            }}
          />
          <Button icon={X} title="关闭用量中心" onClick={close} />
        </div>
        <div className="uc-scroll" ref={scroll}>
          {error && (
            <p className="uc-bad" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className="uc-good" role="status">
              {notice}
            </p>
          )}
          {busy && dataset === 'claude' && data?.dataset !== 'claude' && tab !== 3 && (
            <p role="status">正在读取本机 Claude 记录并按请求去重…</p>
          )}
          {tab === 3 ? (
            q ? (
              <Quotas q={q} />
            ) : (
              <div className="uc-empty">正在读取本机额度…</div>
            )
          ) : data ? (
            <>
              {tab !== 5 && <Filters {...{ data, f, tab, reset, update, week, room, open }} />}
              {tab === 4 ? (
                <Prices data={data} save={save} />
              ) : tab === 5 ? (
                <Settings data={data} save={save} />
              ) : (
                <>
                  {data.dataset === 'power' && data.files.some((x) => x.issue === 'unreadable') && (
                    <p className="uc-warn">部分 PowerTools 存档无法读取，请稍后刷新。</p>
                  )}
                  {tab === 0 ? (
                    data.totals.count ? (
                      <Overview {...{ data, open }} />
                    ) : (
                      <div className="uc-empty">
                        <ChartNoAxesCombined size={32} />
                        <strong>
                          {data.dataset === 'power' && !data.available.power
                            ? '还没有可读的 PowerTools 请求存档'
                            : '该范围暂无记录'}
                        </strong>
                        {data.dataset === 'claude'
                          ? '请切换时间范围或检查本机 Claude 会话记录。'
                          : data.dataset === 'harness'
                            ? '发送消息后，这里会显示本机用量。'
                            : '在 Antigravity 中启用 PowerTools 后，等待它写入本地存档。'}
                        <Button
                          className="uc-link"
                          onClick={() => reset(data.dataset === 'harness' ? 'power' : 'harness')}
                        >
                          切换到 {data.dataset === 'harness' ? 'PowerTools' : 'OK Harness'}
                        </Button>
                      </div>
                    )
                  ) : (
                    <Events {...{ data, f, tab, update, open }} />
                  )}
                  <div className="uc-note">
                    <Activity size={14} />
                    {data.dataset === 'power'
                      ? 'PowerTools 本机存档 · ' +
                        data.files
                          .filter((x) => x.updated)
                          .map((x) => channels[x.channel] + ' ' + time(x.updated))
                          .join(' / ') +
                        ' · CLI 与 Harness 可能重叠，单独统计。'
                      : data.dataset === 'claude'
                        ? 'Claude 本机历史 · 已读取 ' +
                          data.archive.files +
                          ' 个文件' +
                          (data.archive.skipped ? '，跳过 ' + data.archive.skipped + ' 个不可读文件' : '') +
                          '。按请求去重，可能涵盖多个账号。未索引为 Desktop 的主会话归入 CLI。'
                        : '仅统计 Harness 内的请求。整轮记录可能包含多次调用，未上报缓存的记录不参与命中率。'}
                  </div>
                </>
              )}
            </>
          ) : (
            !error && <div className="uc-empty">正在汇总本机记录…</div>
          )}
        </div>
      </div>
    </dialog>
  )
}
