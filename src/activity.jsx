import React, { useState } from 'react'
import {
  Activity,
  ChevronDown,
  SquareTerminal,
  FileText,
  Search,
  FoldVertical,
  RefreshCw,
} from 'lucide-react'
import { api, Rich } from './common'
const toolNames = {
  read: '读取文件',
  search: '搜索',
  fetch: '获取资料',
  execute: '执行命令',
  edit: '编辑文件',
  mcp: 'MCP 调用',
  delegate: '协作',
  tool: '工具调用',
}
const states = {
  running: '运行中',
  completed: '完成',
  failed: '失败',
  denied: '权限已拒绝',
  unknown: '无回执',
}

function titleFor(tools, total) {
  const active = tools.some((t) => t.state === 'running')
  const counts = {}
  for (const t of tools) counts[t.kind] = (counts[t.kind] || 0) + 1
  if (total !== tools.length || Object.keys(counts).length > 3)
    return (active ? '正在使用工具' : '工具调用') + ' · ' + total + ' 次'
  return Object.entries(counts)
    .map(([k, count]) => {
      if (k === 'execute')
        return (
          (active
            ? '正在执行 '
            : tools.some((t) => t.state === 'denied' || t.state === 'unknown')
              ? '命令记录 · '
              : '执行了 ') +
          count +
          ' 条命令'
        )
      if (k === 'read') return (active ? '正在读取文件' : '读取文件') + ' ' + count + ' 次'
      return (toolNames[k] || toolNames.tool) + ' ' + count + ' 次'
    })
    .join(' · ')
}

function ToolSection({ tools, preview, omitted = 0, keepOpen, remember }) {
  const [open, setOpen] = useState(keepOpen || false)
  if (!tools?.length) return null
  const Icon = tools.some((t) => t.kind === 'execute')
    ? SquareTerminal
    : tools[0].kind === 'read'
      ? FileText
      : tools[0].kind === 'search'
        ? Search
        : Activity
  const blocked = tools.filter((t) => t.state === 'failed' || t.state === 'denied').length
  return (
    <details
      className="tool-activity"
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open)
        remember?.(e.currentTarget.open)
      }}
    >
      <summary>
        <Icon size={16} />
        {titleFor(tools, tools.length + omitted)}
        {preview && !open && tools.at(-1)?.label && (
          <code className="command-preview">{tools.at(-1).label}</code>
        )}
        {blocked > 0 && <span>{blocked} 次未完成</span>}
        <ChevronDown size={14} />
      </summary>
      {open && (
        <>
          {omitted > 0 && <small>仅展示最近 {tools.length} 次调用</small>}
          <ol>
            {tools.map((t, i) => (
              <li key={t.index ?? i}>
                <div>
                  {t.label ? (
                    <>
                      {t.kind !== 'execute' && (toolNames[t.kind] || toolNames.tool) + ' '}
                      <code>{t.label}</code>
                    </>
                  ) : (
                    toolNames[t.kind] || toolNames.tool
                  )}
                </div>
                <small data-state={t.state}>
                  {states[t.state]}
                  {t.exitCode != null && t.exitCode !== 0 && ' · ' + t.exitCode}
                </small>
                <small>
                  {t.durationMs == null
                    ? ''
                    : t.durationMs < 1000
                      ? t.durationMs + ' ms'
                      : (t.durationMs / 1000).toFixed(1) + ' s'}
                </small>
              </li>
            ))}
          </ol>
          {tools.some((t) => t.kind === 'execute') && (
            <small className="activity-hint">仅显示命令摘要，省略号表示已隐藏部分内容。</small>
          )}
        </>
      )}
    </details>
  )
}

export function ToolActivity({
  data,
  activity = data?.activity,
  source = data?.seq,
  preview = false,
  keepOpen = false,
  remember,
}) {
  if (!activity?.steps?.length)
    return (
      <ToolSection tools={data?.tools} omitted={data?.omittedTools} keepOpen={keepOpen} remember={remember} />
    )
  const blocks = []
  for (const item of activity.steps) {
    if (item.type === 'tool') {
      if (!blocks.at(-1)?.tools) blocks.push({ index: item.index, tools: [] })
      blocks.at(-1).tools.push(item)
    } else blocks.push(item)
  }
  return (
    <div className="activity-trace">
      {activity.skipped > 0 && <small>已省略更早的 {activity.skipped} 条过程记录</small>}
      {blocks.map((b) =>
        b.tools ? (
          <ToolSection
            key={b.index}
            tools={b.tools}
            preview={preview && b === blocks.at(-1)}
            keepOpen={keepOpen === b.index}
            remember={(open) => remember?.(open ? b.index : null)}
          />
        ) : b.type === 'note' ? (
          <div key={b.index} className="stage-note" data-quote-source={'step-' + source + '-' + b.index}>
            <Rich body={b.text} />
          </div>
        ) : (
          <div key={b.index} className="compact-step">
            <FoldVertical size={16} />
            {b.state === 'completed'
              ? '已压缩上下文'
              : b.state === 'running'
                ? '正在压缩上下文…'
                : '上下文压缩 · 无完成回执'}
          </div>
        ),
      )}
      {activity.limited && <small>本轮较长，仅显示部分过程记录</small>}
    </div>
  )
}

export const HistoryActivity = React.memo(function HistoryActivity({
  room,
  seq,
  onReveal,
  live,
  expanded,
  anchor,
}) {
  const [choice, show] = useState(null),
    [saved, set] = useState(null),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const section = React.useRef()
  const automatic = !!live?.steps?.length
  const detail = automatic ? live : saved
  const open = choice ?? automatic
  // Keep a turn the reader expanded when the next turn takes over.
  React.useEffect(() => {
    if (choice && automatic) set(live)
  }, [choice, automatic, live])
  async function load() {
    wait(true)
    fail('')
    try {
      set(await api('historyActivity', { id: room, seq }))
    } catch (e) {
      fail(e.status ? e.message : '暂时无法读取原记录')
    } finally {
      wait(false)
    }
  }
  const count = detail?.steps.filter((t) => t.type === 'tool').length || 0
  const notes = detail?.steps.filter((t) => t.type === 'note').length || 0
  const label = detail
    ? [count && count + ' 次工具调用', notes && notes + ' 条进度'].filter(Boolean).join(' · ') ||
      (detail.steps.length ? '查看过程' : '没有过程记录')
    : '查看过程'
  React.useLayoutEffect(() => {
    if (!automatic && open && (detail || error)) onReveal(section.current)
  }, [open, automatic, detail, error, onReveal])
  return (
    <div className="history-activity" ref={section}>
      <div>
        <button
          className="trace-trigger"
          aria-expanded={open}
          onClick={() => {
            show(!open)
            if (!open && !detail && !busy) void load()
          }}
        >
          <SquareTerminal size={16} />
          {!automatic && busy ? '正在读取过程…' : label}
          <ChevronDown size={14} />
        </button>
        {open && !automatic && !busy && (
          <button aria-label="重新读取运行过程" title="重新读取运行过程" onClick={load}>
            <RefreshCw size={14} />
          </button>
        )}
      </div>
      {open && (
        <>
          {!automatic && error && <small role="alert">{error}</small>}
          {detail && (
            <ToolActivity
              source={seq}
              activity={detail}
              preview={automatic}
              keepOpen={automatic && expanded.current?.anchor === anchor ? expanded.current.index : false}
              remember={
                automatic
                  ? (index) => {
                      expanded.current = { anchor, index }
                    }
                  : undefined
              }
            />
          )}
        </>
      )}
    </div>
  )
})
