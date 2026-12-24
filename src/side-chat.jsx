import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { MessagesSquare, SquarePen, X, ArrowUp, Square, ChevronDown } from 'lucide-react'
import { Button, Model, Rich, api, Clipboard, shown, directIds } from './common'
import { DraftQuotes, Quoted, wireQuotes, validateDraft } from './quotes'
import { ToolActivity } from './activity'
import { Divider } from './panes'
import { drafts } from './drafts'

const lastViewed = new Map()
const blank = { text: '', quotes: [] }
export function SideChat({ parent, data, seed, agent, close, refresh, toast, jump }) {
  const rooms = data.rooms.filter((r) => r.sideOf === parent.id)
  const choices = data.agents.filter((a) => directIds.includes(a.id) && shown(a) && a.models?.length)
  const [id, choose] = useState(() => lastViewed.get(parent.id) ?? rooms[0]?.id ?? '')
  const [room, set] = useState(null),
    [busy, lock] = useState(false),
    [rev, force] = useState(0)
  const [loadError, warn] = useState('')
  const feed = useRef(),
    el = useRef(),
    consumed = useRef()
  const key = id || 'new:' + parent.id
  const [draft, save] = useState(drafts.get('side:' + key) || blank)
  const r = room?.id === id ? room : null
  const selected =
    r?.members[0] ||
    rooms.find((x) => x.id === id)?.members[0] ||
    draft.who ||
    parent.members.find((m) => choices.some((a) => a.id === m))
  const a = id ? agent(selected || 'codex') : choices.find((a) => a.id === selected) || choices[0]
  function change(patch) {
    const next = { ...draft, ...patch }
    drafts.set('side:' + key, next)
    save(next)
  }
  function pick(value) {
    choose(value)
    lastViewed.set(parent.id, value)
    save(drafts.get('side:' + (value || 'new:' + parent.id)) || blank)
    set(null)
    warn('')
  }
  useEffect(() => {
    if (!id) return
    let stopped = false,
      timer,
      revision,
      history = []
    const load = async () => {
      try {
        const snapshot = await api('state', { id, revision, since: history.at(-1)?.seq || 0 })
        if (stopped) return
        if (!snapshot.unchanged) {
          if (snapshot.selected?.sideOf !== parent.id) throw Error('找不到这条侧边聊天')
          revision = snapshot.revision
          history = history.concat(snapshot.selected.messages)
          set({ ...snapshot.selected, messages: history })
          warn('')
        }
      } catch (err) {
        if (!stopped) warn(err.message)
      }
      if (!stopped) timer = setTimeout(load, document.hidden ? 4400 : !revision ? 25 : 900)
    }
    load()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [id, rev, parent.id])
  useLayoutEffect(() => {
    if (!seed || consumed.current === seed.key) return
    consumed.current = seed.key
    const qs = [...draft.quotes, seed.quote]
    const err = validateDraft(qs)
    if (err) return toast(err)
    const preferred = parent.messages.find((m) => m.seq === seed.quote.seq)?.author
    const who = !id && !draft.who && choices.some((a) => a.id === preferred) ? preferred : draft.who
    change({ quotes: qs, who, text: [draft.text, seed.text].filter(Boolean).join('\n') })
    el.current?.focus({ preventScroll: true })
  }, [seed])
  useLayoutEffect(() => {
    if (!el.current) return
    el.current.style.height = 'auto'
    el.current.style.height = Math.min(145, el.current.scrollHeight) + 'px'
  }, [draft.text])
  const bottom = useRef(true)
  useLayoutEffect(() => {
    if (feed.current && bottom.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [id, r?.messages.length, r?.partial, r?.active, loadError])
  const action = async (op, body = {}) => {
    lock(true)
    try {
      await api(op, { id, key: crypto.randomUUID(), ...body })
      force((n) => n + 1)
      refresh()
    } catch (err) {
      toast(err.message)
    } finally {
      lock(false)
    }
  }
  const blocked = busy || !a?.models?.length || (!!id && (!r || r.active || r.state !== 'open'))
  async function submit() {
    if (blocked || !draft.text.trim()) return
    lock(true)
    try {
      const model = draft.model || parent.models[a.id] || a.model
      const meta = id
        ? { id }
        : {
            kind: 'chat',
            sideOf: parent.id,
            topic: draft.text.trim().slice(0, 54),
            members: [a.id],
            models: { [a.id]: model },
            efforts: {
              [a.id]: draft.effort ?? (model === parent.models[a.id] ? parent.efforts?.[a.id] : ''),
            },
          }
      const { id: newId } = await api(id ? 'post' : 'create', {
        ...meta,
        body: draft.text.trim(),
        quotes: wireQuotes(draft.quotes),
        key: crypto.randomUUID(),
      })
      drafts.delete('side:' + key)
      save(blank)
      bottom.current = true
      if (!id) pick(newId)
      else force((n) => n + 1)
      refresh()
    } catch (err) {
      toast(err.message)
    } finally {
      lock(false)
      el.current?.focus()
    }
  }
  return (
    <aside className="side-chat" aria-label="侧边聊天">
      <Divider pane="chat" />
      <header>
        <MessagesSquare size={18} />
        <h2>侧边聊天</h2>
        <span className="spacer" />
        <Button title="新建侧边聊天" icon={SquarePen} disabled={busy || !id} onClick={() => pick('')} />
        <Button title="关闭侧边聊天" icon={X} onClick={close} />
      </header>
      {rooms.length > 0 && (
        <div className="side-switch">
          <select
            disabled={busy}
            aria-label="切换侧边聊天"
            value={id}
            onChange={(ev) => {
              bottom.current = true
              pick(ev.target.value)
            }}
          >
            <option value="">新侧聊</option>
            {rooms.map((room) => (
              <option key={room.id} value={room.id}>
                {room.topic}
              </option>
            ))}
          </select>
          <ChevronDown size={15} />
        </div>
      )}
      <div
        className="side-feed"
        ref={feed}
        onScroll={(e) => {
          const v = e.currentTarget
          bottom.current = v.scrollHeight - v.scrollTop - v.clientHeight < 60
        }}
      >
        {!id && (
          <div className="side-intro">
            <MessagesSquare size={24} />
            <b>围绕选段提问</b>
            <p>这里只带入选段和本次侧聊的记录。回复保存在侧边，不会发到主对话。</p>
          </div>
        )}
        {id && !r && !loadError && <small>读取侧边聊天…</small>}
        {loadError && <small role="alert">{loadError}</small>}
        {r?.messages.map((m) => (
          <div key={m.seq} className={'side-message ' + (m.author === 'me' ? 'own' : '')}>
            {m.author !== 'me' && (
              <div className="side-name">
                {agent(m.author).name}
                <Clipboard body={m.body} />
              </div>
            )}
            <ToolActivity data={m} />
            <Quoted quotes={m.quotes} jump={jump} />
            <Rich body={m.body} />
          </div>
        ))}
        {r?.active && (
          <div className="side-message">
            <small>{a?.name} 正在回复…</small>
            <ToolActivity data={r.liveUsage} activity={r.liveActivity?.[r.active]} source={r.turn} />
            <Rich body={r.partial || ''} />
          </div>
        )}
        {r?.state === 'paused' && (
          <div className="side-message">
            <ToolActivity data={r.failedTools} />
            <p role="alert">{r.error || '已暂停'}</p>
            <div className="row">
              <Button disabled={busy} onClick={() => action('stop')}>
                取消
              </Button>
              <Button disabled={busy} onClick={() => action('resume')}>
                重试
              </Button>
            </div>
          </div>
        )}
      </div>
      <div className="side-bottom">
        <div className="side-model">
          <select
            aria-label="侧聊成员"
            disabled={!!id || busy}
            value={a?.id || ''}
            onChange={(ev) => change({ who: ev.target.value, model: '', effort: undefined })}
          >
            {choices.map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          {a && (
            <Model
              agent={a}
              value={r?.models[a.id] || draft.model || parent.models[a.id]}
              effort={r?.efforts?.[a.id] ?? draft.effort ?? parent.efforts?.[a.id] ?? ''}
              disabled={!!blocked}
              change={(model, effort) =>
                id ? action('model', { member: a.id, model, effort }) : change({ model, effort })
              }
            />
          )}
        </div>
        {!a?.models?.length && <small>请先连接一位本机 Agent</small>}
        <div className="box">
          <DraftQuotes
            quotes={draft.quotes}
            disabled={busy}
            remove={(q) => change({ quotes: draft.quotes.filter((v) => v !== q) })}
          />
          <textarea
            ref={el}
            rows={2}
            maxLength={24000}
            readOnly={busy}
            aria-label="侧边提问"
            placeholder="在侧边聊天中提问…"
            value={draft.text}
            onChange={(ev) => change({ text: ev.target.value })}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing && ev.keyCode !== 229) {
                ev.preventDefault()
                submit()
              }
            }}
          />
          <div className="row">
            <small>{a?.name} · 独立上下文</small>
            {r?.active ? (
              <Button
                className="send stop"
                title="停止侧边回复"
                disabled={busy}
                icon={Square}
                onClick={() => action('stop')}
              />
            ) : (
              <Button
                className="send"
                title="发送侧边提问"
                icon={ArrowUp}
                disabled={!!blocked || !draft.text.trim()}
                onClick={submit}
              />
            )}
          </div>
        </div>
      </div>
    </aside>
  )
}
