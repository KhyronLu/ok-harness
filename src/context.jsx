import React, { useEffect, useRef, useState } from 'react'
import { Activity, ChevronRight, RefreshCw, Minimize2, Undo2, Bookmark, ArrowUpRight } from 'lucide-react'
import { api, Button } from './common'
import { ToolActivity } from './activity'
import './context.css'

const format = (n) => n?.toLocaleString('en-US') ?? '—'
const asPct = (v, max) => (max ? ((100 * v) / max).toFixed(1) + '%' : '—')
const rows = [
  ['user', '我的消息', '#438df1'],
  ['answers', '成员回复', '#22ac94'],
  ['references', '引用与批注', '#e09d3b'],
  ['files', '附件文本', '#e77744'],
  ['memory', '本地记忆', '#a282ec'],
  ['format', '格式与说明', '#9399a3'],
]
function Sources({ room, selected, close }) {
  const map = new Map(room.messages.map((m) => [m.seq, m]))
  return (
    <details className="ctx-largest">
      <summary>
        查看占用较大的消息 <span>{selected.length}</span>
      </summary>
      {selected.map(({ seq, kinds, weight, excerpt, marked }) => {
        const m = map.get(seq)
        const name = m?.body || '原对话中的历史'
        return (
          <Button
            key={seq}
            disabled={!m}
            onClick={() => {
              close()
              const el = document.querySelector('.center [data-quote-source="' + seq + '"]')
              el?.scrollIntoView({ block: 'center', behavior: 'instant' })
              el?.animate([{ background: 'var(--tint)' }, { background: 'transparent' }], { duration: 1600 })
            }}
          >
            {marked && <Bookmark size={14} />}
            <span className="cut">
              {kinds.includes('memory') ? '记忆 · ' : kinds.includes('files') ? '附件 · ' : ''}
              {name}
            </span>
            <small>
              {excerpt ? '节选 · ' : ''}
              {format(weight)} tok
            </small>
            {!!m && <ArrowUpRight size={13} />}
          </Button>
        )
      })}
    </details>
  )
}

export function ContextPanel({ context, u, details, dashboard, close }) {
  const { room, direct, query } = context
  const [result, set] = useState(null),
    [error, issue] = useState(''),
    [pending, wait] = useState(false)
  const request = useRef(0)
  const read = async (action = 'read', value) => {
    const n = ++request.current
    wait(true)
    issue('')
    try {
      const r = await api('context', {
        id: room.id,
        action,
        value,
        direct,
        query,
        revision: result?.revision,
      })
      if (request.current === n) set(r)
    } catch (e) {
      if (request.current === n) issue(e.message)
    } finally {
      if (request.current === n) wait(false)
    }
  }
  const last = room.messages.at(-1)?.seq
  useEffect(() => {
    read()
    return () => {
      request.current++
    }
  }, [room.id, room.active, last, direct, query])
  const current = result?.current,
    plan = result?.proposal
  const frozen = pending || result?.busy || !!room.active
  const window = u?.window
  const used = u?.used
  const available = window && used != null ? Math.max(0, window - used) : null
  const ratio = window && used != null ? used / window : null
  return (
    <section className="ctx">
      <div className="ctx-line ctx-title">
        <strong>上下文</strong>
        <small className="cut">
          {u?.live ? '生成中' : u?.preview ? '接续预览' : u?.model ? '上轮 · ' + u.model : ''}
        </small>
        <Button icon={RefreshCw} title="刷新上下文" onClick={() => read()} disabled={pending} />
      </div>
      {used != null && !u?.preview && (
        <>
          <div className="ctx-line ctx-used">
            <b className={ratio >= 0.75 ? 'near' : ''}>
              {u.estimatedUsed ? '估算' : '已用'} {window ? asPct(used, window) : format(used) + ' tok'}
            </b>
            <span>{window ? format(used) + ' / ' + format(window) + ' tok' : '窗口上限未上报'}</span>
          </div>
          {window && (
            <>
              <div className="ctx-bar">
                <span
                  style={{
                    width: Math.min(ratio * 100, 100) + '%',
                    background: ratio >= 0.75 ? '#dfa436' : '#438df1',
                  }}
                />
              </div>
              <small>
                窗口剩余{u.estimatedUsed ? '约 ' : ' '}
                {format(available)} tok{result?.group ? ' · 仅代表最近一位成员' : ''}
              </small>
            </>
          )}
        </>
      )}
      {current ? (
        <div aria-busy={pending}>
          <div className="ctx-line ctx-head">
            <strong>{result.native && !result.restart ? '整理后的历史预估' : '下轮历史预估'}</strong>
            <b>≈ {format(current.tokens)} tok</b>
          </div>
          <div className="ctx-bar" aria-label="历史文本构成">
            {rows.map(([k, , color]) => (
              <span
                key={k}
                style={{ width: asPct(current.parts[k], current.tokens), backgroundColor: color }}
              />
            ))}
          </div>
          <div className="ctx-parts">
            {rows
              .filter(([k]) => !['format', 'references'].includes(k) || current.parts[k] > 0)
              .map(([k, name, color]) => (
                <div className="ctx-line" key={k}>
                  <i style={{ backgroundColor: color }} />
                  {name}
                  <span>{format(current.parts[k])}</span>
                  <small>{asPct(current.parts[k], current.tokens)}</small>
                </div>
              ))}
          </div>
          <div className="ctx-comment">
            预计带入 {current.included} / {current.total} 条
            {current.excerpts ? '，其中 ' + current.excerpts + ' 条为节选' : ''}
            {result.pinCount ? '，重点 ' + current.pinned + ' / ' + result.pinCount + ' 条' : ''}
            。占比按历史文本估算，{result.draft ? '按当前草稿挑选，' : ''}不含新消息、图片本体和未上报的开销。
          </div>
          {!!current.largest.length && <Sources room={room} selected={current.largest} close={close} />}
          <div className="ctx-line ctx-limit">
            <label htmlFor="context-budget">自动压缩阈值</label>
            <select
              id="context-budget"
              disabled={frozen}
              value={result.auto}
              onChange={(ev) => read('threshold', Number(ev.target.value))}
            >
              {result.thresholdOptions.map((v) => (
                <option value={v} key={v}>
                  {v ? format(v) + ' tok' : result.global ? '跟随全局 · ' + format(result.global) : '自动'}
                </option>
              ))}
            </select>
          </div>
          <div className="ctx-comment">
            {result.limit
              ? '本对话每次整理的历史最多约 ' + format(result.limit) + ' tok。'
              : '按通道上限与已知模型窗口自动节选。'}
            {result.native && 'Orca 仅在后台切换会话，原会话保留。'}
            {result.original && '选定接续成员后用量可能变化。'}
            {result.busy ? '请等本轮结束后再调整。' : '仍在当前对话继续。仅本机节选，不调用模型，原文保留。'}
          </div>
          {result.compaction && (
            <div className="ctx-line ctx-undo" role="status">
              <small>
                {new Date(result.compaction.at).toLocaleDateString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                })}{' '}
                已压缩 · {format(result.compaction.from)} → {format(result.compaction.to)}
              </small>
              <Button disabled={frozen} icon={Undo2} onClick={() => read('undo')}>
                撤销压缩
              </Button>
            </div>
          )}
          {(!result.compaction || plan) && (
            <div className="ctx-line ctx-action">
              <small>
                {plan
                  ? '预计 ' + format(current.tokens) + ' → ' + format(plan.tokens) + ' tok'
                  : result.busy
                    ? '本轮尚未结束'
                    : '历史较短，暂不需要压缩'}
              </small>
              <Button
                className="primary"
                icon={Minimize2}
                onClick={() => read('compact')}
                disabled={!plan || frozen}
              >
                压缩会话
              </Button>
            </div>
          )}
          <details className="ctx-notes">
            <summary>工具与系统开销</summary>
            <ToolActivity data={u} />
            <div className="ctx-comment">
              系统提示词、MCP 工具定义、Skills 和服务端记忆的独立 token
              数未上报。工具次数仅来自本轮已记录的调用。附件和记忆按已选入的文本统计。
            </div>
          </details>
        </div>
      ) : (
        pending && <div className="ctx-comment">正在核对本机历史…</div>
      )}
      {error && <div role="alert">{error}</div>}
      <Button icon={Activity} className="choice" onClick={details}>
        速度、输入输出和显示设置
        <span className="spacer" />
        <ChevronRight size={16} />
      </Button>
      <Button className="choice uc-link" onClick={dashboard}>
        用量中心 · 请求、缓存与额度
        <span className="spacer" />
        <ChevronRight size={16} />
      </Button>
    </section>
  )
}
