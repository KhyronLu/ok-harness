import React from 'react'
import { UserRound, Bot, Sparkle, AudioLines, Orbit, MessagesSquare, X, Check, Copy } from 'lucide-react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
export const time = (ms) =>
  new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const date = (ms) => new Date(ms).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
export const labels = {
  open: '待发言',
  discussing: '讨论中',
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
  unknown: '请到 Orca 核对',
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
export async function api(op, params = {}) {
  const response = await fetch('/api/' + op, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-OKH': '1' },
    body: JSON.stringify(params),
  })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status })
  return data
}
export function Avatar({ id }) {
  const Icon =
    {
      me: UserRound,
      antigravity: Sparkle,
      codex: Bot,
      dsh: AudioLines,
      workbuddy: MessagesSquare,
      grok: Orbit,
      'grok-local': Orbit,
      claude: MessagesSquare,
    }[id.split(':')[0]] || Bot
  return (
    <span className={'avatar ' + id.split(':')[0]}>
      <Icon size={23} strokeWidth={1.65} />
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
export const Rich = React.memo(function Rich({ body }) {
  return (
    <div className="rich">
      <Markdown
        remarkPlugins={[gfm]}
        components={{
          table: ({ children }) => (
            <div className="table-scroll">
              <table>{children}</table>
            </div>
          ),
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) =>
            /^https?:\/\//.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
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
  off: '关闭',
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
  ultra: 'Ultra',
  persistent: '持续',
}
export const effortLabel = (v) => effortNames[v] || v
export function Model({ agent, value, effort = '', change, disabled = false, original = false }) {
  if (!agent?.models?.length) return null
  const chosen = agent.models.find((m) => m.id === value)
  const model = chosen || agent.models.find((m) => m.id === agent.model) || agent.models[0]
  const originalModel = original && !chosen
  const levels = model.efforts || []
  const fallback = originalModel
    ? '沿用原会话'
    : model.defaultEffort
      ? '默认 · ' + effortLabel(model.defaultEffort)
      : '默认'
  return (
    <>
      <select
        className="pick-model"
        aria-label={agent.name + ' 模型'}
        title={(originalModel ? '沿用原会话' : model.label) + ' · 选择模型'}
        disabled={disabled}
        value={originalModel ? '' : model.id}
        onChange={(event) => change(event.target.value, '')}
      >
        {originalModel && (
          <option value="" disabled>
            沿用 Orca 模型
          </option>
        )}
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
        <option value="">{levels.length ? '推理 · ' + fallback : '推理 · 自动'}</option>
        {levels.map((o) => (
          <option key={o.value} value={o.value}>
            推理 · {effortLabel(o.value)}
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
        <option key={p.id} value={p.id}>
          {p.name}
          {p.branch ? ' / ' + p.branch : ''}
        </option>
      ))}
    </select>
  )
}
export const shown = (a) => !a.disabled
export const kind = (a) =>
  a?.desktop ? '本机直连' : a?.bot ? 'Orca Bot' : a?.persona ? '本地 Bot' : a?.external ? '外部成员' : 'Agent'
