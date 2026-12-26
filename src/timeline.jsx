import React, { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Bookmark, FileText, GitFork, NotebookPen, Quote } from 'lucide-react'
import { Avatar, Button, Clipboard, effortLabel, kind, Rich, time } from './common'
import { HistoryActivity, ToolActivity } from './activity'
import { Files } from './files'
import { Quoted, quoteLabel } from './quotes'
import { ReviewButton, Reviews } from './review'
import { SelectionActions } from './selection'
import { Changes } from './team'
import { placeTurns, TurnChanges } from './turn-changes'

// A long conversation starts with its newest messages. Older ones are added
// while the reader scrolls up, so opening and streaming stay equally fast.
const page = 60
const tail = (messages) => messages[messages.length - page]?.seq || 0
// Where the reader was: the scroll position, -1 for the end, and the first
// message that was on the page.
const positions = new Map()

// Show one message, even if it is not on the page yet or its conversation is
// still being opened.
let wanted = null
const waiting = new Set()
export function reveal(room, seq) {
  wanted = { room, seq }
  for (const look of waiting) look()
}

function HistoryReference({ item }) {
  if (item.kind === 'quote')
    return (
      <div className="history-quote">
        <blockquote>
          <Quote size={14} />
          <span>{item.excerpt}</span>
        </blockquote>
        {item.comment && <Rich body={item.comment} />}
      </div>
    )
  return (
    <div className="history-file" title="来自原会话的附件引用，未复制文件内容">
      <FileText size={18} />
      <span className="cut">{item.name}</span>
      <small>历史附件</small>
    </div>
  )
}
const phases = { verify: '验收', synthesis: '汇总分工', review: '交叉互评', answers: '独立回答' }
const stage = (m) =>
  m.phase === 'work' ? '执行 · ' + (m.task || '分工') : phases[m.phase] || (m.review ? '互评' : '第 ' + m.round + ' 轮')
const copied = (m) =>
  [
    ...(m.quotes || []).map(quoteLabel),
    ...(m.references || []).map((ref) =>
      ref.kind === 'file' ? ref.name : [ref.excerpt, ref.comment].filter(Boolean).join('\n'),
    ),
    m.body,
  ]
    .filter(Boolean)
    .join('\n\n')

// Finished messages do not change while an answer is being written, so they
// are only drawn again when something about them did. `calls` never changes
// identity: each entry runs the handler of the latest render, so a message
// drawn long ago still acts on what is on the page now.
const alike = (a, b) =>
  Object.keys(b).every(
    (k) => a[k] === b[k] || (['turns', 'reviews'].includes(k) && JSON.stringify(a[k]) === JSON.stringify(b[k])),
  )
const Message = React.memo(function Message({
  m, room, group, together, host, original, previous, trailing, live, preview, turns, reviews, review,
  locked, marked, markable, branchable, keep, agents, calls, onReveal, expandedTools, expandedHistory,
}) {
  const mine = m.author === 'me'
  const { agent, act, jump, saveMemory, quoteReview, branch } = calls
  return (
    <>
      <div className={'message ' + (mine ? 'mine' : 'answer') + (group ? ' group' : '')}>
        {group && !mine && <Avatar id={m.author} />}
        <div className="message-content">
          {mine && m.steered && <small className="note-tag">已加入正在进行的回复</small>}
          {mine && m.note && <small className="note-tag">补充说明 · 交给接下来的成员</small>}
          {group && !mine && (
            <div className="speaker">
              <b>{agent(m.author).name}</b>
              <small>
                {together
                  ? [
                      stage(m),
                      agent(m.author).models?.find((x) => x.id === m.model)?.label || m.model,
                      m.effort && effortLabel(m.effort),
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : m.author === 'claude-history'
                    ? '历史记录'
                    : m.author === host
                      ? '主持人'
                      : kind(agent(m.author))}
              </small>
            </div>
          )}
          {!mine && original && (
            <HistoryActivity
              room={room}
              expanded={expandedHistory}
              anchor={previous}
              seq={m.seq}
              onReveal={onReveal}
              live={live}
            />
          )}
          {!mine && (
            <ToolActivity
              data={m}
              keepOpen={m.turn && m.turn === expandedTools.current?.turn ? expandedTools.current.index : false}
            />
          )}
          <div className="message-body" data-quote-source={m.seq}>
            <Quoted quotes={m.quotes} jump={jump} />
            <Files room={room} files={m.files} />
            {m.references?.map((item, i) => (
              <HistoryReference key={i} item={item} />
            ))}
            {m.body && <Rich body={m.body} />}
          </div>
          {turns?.map((turn) => (
            <TurnChanges key={turn.id} turn={turn} act={act} disabled={locked} />
          )) || (m.changes && <Changes changes={m.changes} />)}
          {reviews && <Reviews reviews={reviews} {...{ agent, act }} quote={quoteReview} />}
          {review && (
            <ReviewButton
              m={{ seq: m.seq, author: m.author === 'claude-history' ? 'claude-code' : m.author }}
              {...{ agents, act }}
              prominent={!!(m.changes?.count || turns?.some((t) => t.count))}
              disabled={locked}
            />
          )}
          <div className={'byline' + (marked ? ' marked' : '')}>
            <small>{time(m.at)}</small>
            <Clipboard body={copied(m)} />
            {keep && m.body && (
              <Button title="保存到 Basic Memory" icon={NotebookPen} onClick={() => saveMemory(m.body)} />
            )}
            {markable && (
              <Button
                icon={Bookmark}
                aria-pressed={marked}
                title={marked ? '取消重点' : '标记为上下文重点'}
                onClick={() => act('contextPin', { seq: m.seq })}
              />
            )}
            {branchable && (
              <Button
                icon={GitFork}
                title={mine ? '从这里分叉，重新提问' : '从这里分叉'}
                onClick={() => branch(m.seq)}
              />
            )}
          </div>
        </div>
      </div>
      {preview && <ToolActivity activity={preview} source={'after-' + m.seq} preview />}
      {trailing && (
        <HistoryActivity
          room={room}
          expanded={expandedHistory}
          anchor={m.seq}
          seq={m.seq}
          onReveal={onReveal}
          live={live}
        />
      )}
    </>
  )
}, alike)

export function Timeline({ r, live, agent, agents, act, picking, jump, saveMemory, quoteReview, branch, local }) {
  const canReview = local && r.kind === 'chat' && !r.group && !r.sideOf && r.state !== 'closed'
  const reviewBusy =
    !!r.active || !!r.queue?.length || !!r.continuation?.codex || r.reviews?.some((v) => v.state === 'running')
  const locked = reviewBusy || r.work?.state === 'running'
  const turns = placeTurns(r.messages, r.turns)
  const expandedTools = useRef(null)
  const expandedHistory = useRef(null)
  const handlers = { agent, act, jump, saveMemory, quoteReview, branch }
  const newest = useRef()
  newest.current = handlers
  const [calls] = useState(() =>
    Object.fromEntries(Object.keys(handlers).map((name) => [name, (...args) => newest.current[name](...args)])),
  )
  // The roster arrives anew with every update, mostly unchanged.
  const roster = useRef(agents)
  if (roster.current !== agents && JSON.stringify(roster.current) !== JSON.stringify(agents)) roster.current = agents
  const [from, setFrom] = useState(() => {
    const last = positions.get(r.id)
    return last?.top >= 0 ? last.from : tail(r.messages)
  })
  const start = Math.max(0, r.messages.findIndex((m) => m.seq >= from))
  const visible = r.messages.slice(start)
  const [asked, look] = useReducer((n) => n + 1, 0)
  const anchor = useRef(null)
  const ref = useRef(),
    [down, set] = useState(false)
  const remember = React.useCallback(() => {
    const el = ref.current
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 55
    positions.set(r.id, { top: bottom ? -1 : el.scrollTop, from })
    set(!bottom)
  }, [r.id, from])
  // Add earlier messages above without moving what is being read.
  const older = (first = Math.max(0, start - page)) => {
    if (!start || anchor.current) return
    const node = ref.current.querySelector('.message')
    anchor.current = { node, top: node?.getBoundingClientRect().top }
    setFrom(r.messages[first].seq)
  }
  const latest = useRef()
  latest.current = remember
  const revealHistory = React.useCallback((section) => {
    const el = ref.current
    if (!el || !section) return
    const viewport = el.getBoundingClientRect()
    const box = section.getBoundingClientRect()
    // Don't take the reader back if they scrolled away during the async lookup.
    if (box.top < viewport.top - 1 || box.top >= viewport.bottom) return
    const amount = Math.min(box.top - viewport.top - 8, box.bottom - viewport.bottom + 12)
    if (amount > 0) el.scrollTop += amount
    // Update synchronously, before ResizeObserver tries to follow the last message.
    latest.current()
  }, [])
  useLayoutEffect(() => {
    const el = ref.current
    const held = anchor.current
    anchor.current = null
    if (held?.node?.isConnected) {
      el.scrollTop += held.node.getBoundingClientRect().top - held.top
      remember()
    } else if (positions.get(r.id)?.top === -1) {
      el.scrollTop = el.scrollHeight
      remember()
    }
  }, [from])
  useLayoutEffect(() => {
    const el = ref.current
    const last = positions.get(r.id)?.top ?? -1
    el.scrollTop = last < 0 ? el.scrollHeight : last
    remember()
  }, [r.messages.length, r.partial, r.summary, r.active, live?.version])
  // At the end of a conversation that keeps growing, let go of old messages.
  useEffect(() => {
    if (visible.length > page * 3 && positions.get(r.id)?.top === -1) setFrom(tail(r.messages))
  }, [r.messages.length])
  useEffect(() => {
    waiting.add(look)
    return () => void waiting.delete(look)
  }, [])
  useLayoutEffect(() => {
    if (wanted?.room !== r.id) return
    const index = r.messages.findIndex((m) => m.seq === wanted.seq)
    if (index < 0) return
    if (index < start) return setFrom(r.messages[Math.max(0, index - 10)].seq)
    const el = ref.current.querySelector('[data-quote-source="' + wanted.seq + '"]')
    wanted = null
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    el.animate([{ background: 'var(--tint)' }, { background: 'transparent' }], { duration: 1500 })
    remember()
  }, [asked, r.messages.length, from])
  useLayoutEffect(() => {
    const el = ref.current
    const observer = new ResizeObserver(() => {
      if (positions.get(r.id)?.top === -1) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [r.id])
  return (
    <div
      className="timeline"
      ref={ref}
      onScroll={(ev) => {
        remember()
        if (ev.currentTarget.scrollTop < 500) older()
      }}
    >
      <div className="stream">
        {r.group && !r.messages.length && (
          <div className="empty-group">
            <div>
              {r.members.map((id) => (
                <Avatar id={id} key={id} />
              ))}
            </div>
            <h3>把同一个问题发给大家</h3>
            <p>{r.members.map((id) => agent(id).name).join('、')} 会各自回答。输入 @ 可指定成员。</p>
          </div>
        )}
        {start > 0 && (
          <Button className="older" icon={ArrowUp} onClick={() => older()}>
            更早的消息还有 {start} 条
          </Button>
        )}
        {visible.map((m, i) => {
          const mine = m.author === 'me'
          const next = visible[i + 1]
          const original =
            !!local &&
            ['codex', 'antigravity', 'claude'].includes(r.origin?.source) &&
            !!r.origin.id &&
            m.seq <= r.origin.through
          const current = live?.through === m.seq
          const reviews = canReview && !mine ? r.reviews?.filter((v) => v.seq === m.seq) : undefined
          const mineTurns = turns.get(m.seq)
          const review =
            canReview && !mine && !next && !r.active && !reviews?.some((v) => v.state === 'running')
          return (
            <Message
              key={m.seq}
              {...{ m, original, review, calls, expandedTools, expandedHistory }}
              room={r.id}
              group={r.kind === 'meeting' || !!r.mixed || !!r.handoff}
              together={!!r.group}
              host={r.host}
              previous={r.messages[start + i - 1]?.seq}
              trailing={original && mine && (!next || next.author === 'me' || next.seq > r.origin.through)}
              live={original && current ? live.activity : null}
              preview={original && !next && current && live.trailing ? live.trailing : null}
              turns={mineTurns}
              reviews={reviews?.length ? reviews : undefined}
              locked={!!(mineTurns || review) && !!locked}
              marked={!!r.contextPins?.includes(m.seq)}
              markable={r.kind === 'chat'}
              branchable={!!branch}
              keep={!!saveMemory}
              agents={roster.current}
              onReveal={revealHistory}
            />
          )
        })}
        {r.group &&
          Object.entries(r.groupIssues || {}).map(([id, error]) => (
            <div className="group-issue" key={id}>
              <Avatar id={id} />
              <b>{agent(id).name}</b>
              {error}
            </div>
          ))}
        {r.group && r.interrupted && <small>本轮已停止，已收到的回复均已保留。</small>}
        {r.group &&
          r.responding?.map((id) => (
            <div className="message answer group" key={id}>
              <Avatar id={id} />
              <div>
                <b>{agent(id).name}</b>
                <ToolActivity activity={r.liveActivity?.[id]} source={r.turn + '-' + id} />
                <small className="typing">
                  {' '}
                  {r.phase === 'work'
                    ? '正在执行「' + (r.work?.tasks.find((t) => t.state === 'running' && t.target === id)?.title || '分工') + '」…'
                    : r.phase === 'verify'
                      ? '正在验收…'
                      : r.phase === 'synthesis'
                        ? '正在汇总方案和分工…'
                        : r.review
                          ? '正在互评…'
                          : '正在独立回答…'}
                </small>
              </div>
            </div>
          ))}
        {live?.preview && live.pending && live.through === r.messages.at(-1)?.seq &&
          r.messages.at(-1)?.author === 'me' && (
            <div className="message answer"><div><Rich body={live.preview} /></div></div>
          )}
        {r.error && <ToolActivity data={r.failedTools} />}
        {r.active && !r.group && (
          <div className="message answer">
            {(r.kind === 'meeting' || r.mixed) && <Avatar id={r.active} />}
            <div>
              {(r.kind === 'meeting' || r.mixed) && <b>{agent(r.active).name}</b>}
              <ToolActivity
                key={r.turn}
                data={r.liveUsage}
                activity={r.liveActivity?.[r.active]}
                source={r.turn}
                remember={(index) => {
                  expandedTools.current = index ? { turn: r.turn, index } : null
                }}
              />
              {!r.partial && <small className="typing"> 正在回复…</small>}
              <div data-quote-source={'live-' + r.turn}>
                <Rich body={r.partial || ''} />
              </div>
            </div>
          </div>
        )}
        {r.summary && (
          <div className="summary" data-quote-source="summary">
            <h3>
              <FileText size={19} /> {r.group ? '群聊纪要' : '会议纪要'}
            </h3>
            <Rich body={r.summary} />
          </div>
        )}
        <SelectionActions scope={ref} {...picking} />
        {down && (
          <Button
            className="jump"
            title="最新消息"
            icon={ArrowDown}
            onClick={() => {
              ref.current.scrollTop = ref.current.scrollHeight
            }}
          />
        )}
      </div>
    </div>
  )
}
