import React from 'react'
import {
  UserRound,
  Bot,
  Sparkle,
  AudioLines,
  Orbit,
  MessagesSquare,
  X,
  ChevronDown,
  Check,
  Copy,
} from 'lucide-react'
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
      claude: MessagesSquare,
    }[id] || Bot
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
export function Model({ agent, value, change }) {
  if (!agent?.models?.length) return null
  return (
    <select
      aria-label={agent.name + ' 模型'}
      value={value || agent.model}
      onChange={(ev) => change(ev.target.value)}
    >
      {agent.models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </select>
  )
}
export function Project({ data, value, change }) {
  return (
    <select aria-label="关联项目" value={value} onChange={(ev) => change(ev.target.value)}>
      <option value="">不关联项目</option>
      {data.projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name} / {p.branch}
        </option>
      ))}
    </select>
  )
}
export const shown = (a) => !a.disabled
export const kind = (a) =>
  a?.bot ? 'Orca Bot' : a?.persona ? '本地 Bot' : a?.external ? '外部成员' : 'Agent'
