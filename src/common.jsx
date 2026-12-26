import React from 'react'
import { UserRound, Bot, Orbit, X, Check, Copy } from 'lucide-react'
import codex from '../vendor/agent-icons/codex.svg?inline'
import antigravity from '../vendor/agent-icons/antigravity.svg?inline'
import dsh from '../vendor/agent-icons/deepseek.svg?inline'
import workbuddy from '../vendor/agent-icons/workbuddy.svg?inline'
import claude from '../vendor/agent-icons/claude.svg?inline'
import claudeCode from '../vendor/agent-icons/claudecode.svg?inline'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import gfm from 'remark-gfm'
export const time = (ms) =>
  new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const date = (ms) => new Date(ms).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
export const labels = {
  open: '待发言',
  discussing: '讨论中',
  working: '执行中',
  paused: '已暂停',
  waiting_external: '等待回复',
  closed: '已结束',
  pending: '未开始',
  completed: '完成',
  claimed: '已领取',
  succeeded: '成功',
  failed: '失败',
  ready: '待派发',
  gate: '待决策',
  dispatched: '已派发',
  blocked: '等待处理',
  unknown: '状态待核对',
  stopped: '已停止',
  starting: '正在派发',
  summarizing: '正在汇总',
  running: '执行中',
  partial: '部分完成',
  creating: '创建中',
  accepted: '已通知，等待回复',
  queued: '等待通知',
  sending: '通知中',
  manual: '等待手动回复',
}
export async function api(op, params = {}, signal) {
  const response = await fetch('/api/' + op, {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-OKH': '1' },
    body: JSON.stringify(params),
  }).catch((err) => {
    // The browser's own wording is English and says nothing useful.
    throw signal?.aborted ? err : new Error('连接中断，请稍后重试')
  })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status, windowCode: data.windowCode })
  return data
}
const marks = new Map(
  Object.entries({
    codex,
    antigravity,
    dsh,
    workbuddy,
    claude,
    'claude-history': claude,
    'claude-code': claudeCode,
  }),
)
// Transcript authors are display-only and never join the live agent roster.
export const manualMembers = new Map([
  ['manual-gemini', { id: 'manual-gemini', name: 'Gemini', avatar: 'gemini-mac' }],
  ['manual-grok', { id: 'manual-grok', name: 'Grok Bot', avatar: 'grok' }],
  ['manual-antigravity', { id: 'manual-antigravity', name: 'Antigravity', avatar: 'antigravity' }],
])
export function Avatar({ id }) {
  const name = manualMembers.get(id)?.avatar || id.split(':')[0]
  const mark = marks.get(name)
  const Icon = name === 'me' ? UserRound : ['grok', 'grok-local'].includes(name) ? Orbit : Bot
  return (
    <span className={'avatar ' + name}>
      {name === 'gemini-mac' ? (
        <svg width="23" height="23" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#4e86f7" d="M12 0Q13 11 24 12Q13 13 12 24Q11 13 0 12Q11 11 12 0Z" />
        </svg>
      ) : mark ? <img alt="" draggable={false} src={mark} /> : <Icon size={23} strokeWidth={1.65} />}
    </span>
  )
}
export function Button({ icon: Icon, children, title, ...props }) {
  return (
    <button type="button" title={title} aria-label={title} {...props}>
      {Icon && <Icon size={18} />} {children}
    </button>
  )
}
export function Sheet({ title, close, children }) {
  const ref = React.useRef(null)
  React.useEffect(() => {
    const d = ref.current
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <article>
        <header>
          <h2>{title}</h2>
          <Button icon={X} title="关闭" onClick={close} />
        </header>
        {children}
      </article>
    </dialog>
  )
}
export const PreviewContext = React.createContext(null)
export function publicURL(raw) {
  if (
    typeof raw !== 'string' ||
    !/^https?:\/\//i.test(raw) ||
    raw.length > 8192 ||
    /[\u0000-\u001f]/.test(raw)
  )
    return
  try {
    const url = new URL(raw)
    if (url.host && !url.username && !url.password && url.origin !== location.origin) return url.href
  } catch {}
}
function MessageLink({ href, children }) {
  const preview = React.useContext(PreviewContext)
  const url = publicURL(href)
  const local = (href && !/^(?:\/\/|#|[a-z][a-z\d+.-]*:)/i.test(href)) || /^file:\/\/\//i.test(href || '')
  if (!url && (!preview || !local)) return <span>{children}</span>
  if (!url)
    return (
      <button
        type="button"
        className="document-link"
        title={href}
        onClick={(e) => {
          const seq = Number(
            e.currentTarget.closest('[data-quote-source]')?.getAttribute('data-quote-source'),
          )
          preview({ href, seq, kind: 'file' })
        }}
      >
        {children}
      </button>
    )
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        if (!preview || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
        e.preventDefault()
        preview({ url, kind: 'site' })
      }}
    >
      {children}
    </a>
  )
}
export const Rich = React.memo(function Rich({ body }) {
  return (
    <div className="rich">
      <Markdown
        remarkPlugins={[gfm]}
        urlTransform={(s) => (s.startsWith('file:///') ? s : defaultUrlTransform(s))}
        components={{
          table: ({ children }) => (
            <div className="table-scroll">
              <table>{children}</table>
            </div>
          ),
          img: ({ alt, src }) => <MessageLink href={src}>{alt || '查看图片'}</MessageLink>,
          a: ({ href, children }) => <MessageLink href={href}>{children}</MessageLink>,
        }}
      >
        {body}
      </Markdown>
    </div>
  )
})
export function Clipboard({ body }) {
  const [ok, set] = React.useState(false)
  return (
    <Button
      icon={ok ? Check : Copy}
      title={ok ? '已复制' : '复制'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(body)
          set(true)
          setTimeout(() => set(false), 1500)
        } catch {
          window.prompt('复制文本', body)
        }
      }}
    />
  )
}
const effortNames = {
  off: 'Off',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
  auto: 'Auto',
  default: 'Default',
}
export const effortLabel = (v) => effortNames[v] || v
export function Model({ agent, value, effort = '', change, disabled = false }) {
  if (!agent?.models?.length) return null
  const chosen = agent.models.find((m) => m.id === value)
  const model = chosen || agent.models.find((m) => m.id === agent.model) || agent.models[0]
  const levels = model.efforts || []
  const fallback = model.defaultEffort
      ? 'Default · ' + effortLabel(model.defaultEffort)
      : 'Default'
  return (
    <>
      <select
        className="pick-model"
        aria-label={agent.name + ' 模型'}
        title={model.label + ' · 选择模型'}
        disabled={disabled}
        value={model.id}
        onChange={(event) => change(event.target.value, '')}
      >
        {agent.models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      <select
        className="pick-effort"
        aria-label={agent.name + ' 推理强度'}
        title={
          levels.length
            ? '推理强度 · ' + (effort ? effortLabel(effort) : fallback)
            : '此模型未提供可调推理强度'
        }
        disabled={disabled || !levels.length}
        value={effort}
        onChange={(event) => change(model.id, event.target.value)}
      >
        <option value="">{levels.length ? fallback : 'Auto'}</option>
        {levels.map((o) => (
          <option key={o.value} value={o.value}>
            {effortLabel(o.value)}
          </option>
        ))}
      </select>
    </>
  )
}
export function Project({ data, value, change }) {
  return (
    <select aria-label="关联项目" value={value} onChange={(ev) => change(ev.target.value)}>
      <option value="">不关联项目</option>
      {data.projects.map((p) => (
        <option key={p.id} value={p.id} disabled={p.offline}>
          {p.name}
          {p.offline ? ' · 离线' : p.branch ? ' / ' + p.branch : ''}
        </option>
      ))}
    </select>
  )
}
export const directIds = ['codex', 'antigravity', 'dsh', 'workbuddy', 'claude-code']
export const shown = (a) => !a.disabled && !a.linkedChat
export const kind = (a) =>
  manualMembers.has(a?.id) ? '手动录入' : a?.desktop ? '原窗口' : a?.persona ? '本地 Bot' : a?.external ? '外部成员' : 'Agent'
