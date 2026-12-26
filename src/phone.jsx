import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Bell,
  BellRing,
  Check,
  ChevronDown,
  ChevronLeft,
  LogOut,
  ScanLine,
  Square,
  WifiOff,
} from 'lucide-react'
import { Avatar, Button, Rich, Sheet, time } from './common'
import { ToolActivity } from './activity'

async function phone(op, params = {}) {
  const res = await fetch('/phone/api/' + op, {
    method: 'POST',
    headers: { 'X-OKH': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(25000),
  })
  const json = await res.json()
  if (!res.ok) throw Object.assign(new Error(json.error), { status: res.status })
  return json
}
const provider = (id) => ({ codex: 'Codex', antigravity: 'Antigravity', dsh: 'DeepSeek', workbuddy: 'WorkBuddy' }[id] || id)
const labels = { running: '正在执行', done: '已完成', paused: '已暂停', idle: '空闲', stopped: '已停止', failed: '执行中断' }
const taskLabels = { queued: '等待', running: '执行中', done: '完成', failed: '失败', skipped: '跳过' }
const outcomes = { stopped: '已停止本轮任务', queued: '已排入原对话', sent: '已发送，正在同步' }
const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(20)), (x) => x.toString(16).padStart(2, '0')).join('')
const disconnected = '连接中断，正在重连'
function Session({ entry, back, authLost, bell, alerts, notice }) {
  const [state, set] = useState(),
    [draft, type] = useState(''),
    [offline, wait] = useState(false),
    [error, fail] = useState(''),
    [busy, work] = useState(false),
    [confirm, ask] = useState(''),
    [jump, showJump] = useState(false)
  const pane = useRef(),
    near = useRef(true),
    current = useRef(),
    refresh = useRef(),
    pending = useRef(),
    restoring = useRef()
  const id = entry.id
  useEffect(() => {
    let live = true,
      timer,
      reading = false
    async function read() {
      if (!live || reading || document.hidden) return
      reading = true
      clearTimeout(timer)
      try {
        const old = current.current
        const v = await phone('read', { id, rev: old?.rev, seq: old?.seq })
        if (!live) return
        wait(false)
        if (!v.unchanged) {
          if (old && v.status === 'done' && (old.status === 'running' || v.seq > old.seq))
            notice(v.group ? '团队执行已更新' : provider(v.member) + ' 已完成回复')
          // Older messages may have been loaded while the poll was in flight.
          const previous = current.current,
            rows = v.messages
          const messages = !rows
            ? previous.messages
            : previous && rows.some((m) => m.seq === previous.seq)
              ? previous.messages.filter((m) => m.seq < rows[0].seq).concat(rows)
              : rows
          const next = {
            ...v,
            messages,
            more: previous && messages[0]?.seq === previous.messages[0]?.seq ? previous.more : v.more,
          }
          current.current = next
          set(next)
        }
      } catch (e) {
        if (!live) return
        if ([401, 403].includes(e.status)) {
          authLost()
          return
        }
        wait(e.status ? e.message : disconnected)
      } finally {
        reading = false
        if (live) timer = setTimeout(read, 1600)
      }
    }
    refresh.current = read
    read()
    window.addEventListener('online', read)
    document.addEventListener('visibilitychange', read)
    return () => {
      live = false
      clearTimeout(timer)
      window.removeEventListener('online', read)
      document.removeEventListener('visibilitychange', read)
    }
  }, [id])
  const bottom = () => {
    const p = pane.current
    p.scrollTop = p.scrollHeight
    near.current = true
    showJump(false)
  }
  useLayoutEffect(() => {
    const p = pane.current
    if (restoring.current) {
      p.scrollTop += p.scrollHeight - restoring.current
      restoring.current = null
    } else if (near.current) bottom()
  }, [state])
  async function older() {
    const old = current.current
    try {
      const v = await phone('older', { id, before: old.messages[0].seq })
      if (!pane.current || current.current !== old) return
      restoring.current = pane.current.scrollHeight
      current.current = { ...old, messages: v.messages.concat(old.messages), more: v.more }
      set(current.current)
    } catch (e) {
      fail(e.message)
    }
  }
  async function act(op, token) {
    if (busy || !token) return
    work(true)
    fail('')
    ask('')
    // A lost reply can arrive after the turn has already advanced. Retry
    // the original receipt so the server cannot post the same message twice.
    if (!pending.current || pending.current.op !== op ||
        (op === 'send' ? pending.current.text !== draft : pending.current.token !== token))
      pending.current = { op, text: op === 'send' ? draft : '', key: newKey(), token }
    try {
      const result = await phone(op, { id, ...pending.current })
      pending.current = null
      if (!pane.current) return
      if (op === 'send') {
        type('')
        bottom()
      }
      notice(outcomes[result.outcome])
      refresh.current()
    } catch (e) {
      if (e.status) pending.current = null
      fail(e.status ? e.message : '未收到确认，重试会先核对上次提交。')
    } finally {
      work(false)
    }
  }
  const running = state?.status === 'running'
  const native = state?.route === 'native'
  const waiting = running && state.directCodex
  const canStop = running && state.write && (!state.directCodex || state.canStop)
  useEffect(() => {
    if (confirm && (!canStop || state.token !== confirm)) ask('')
  }, [confirm, canStop, state?.token])
  const disabled = busy || !!offline || !state
  return (
    <div className="ph-thread">
      <div className="ph-bar">
        <Button title="已配对对话" icon={ChevronLeft} onClick={back} />
        <div className="ph-title">
          <b className="cut">{state?.topic || entry.topic}</b>
          <small>
            <i className={offline ? 'lost' : running ? 'on' : ''} />
            {state?.group
              ? (state.members || []).map((id) => state.memberNames?.[id] || provider(id)).join(' · ')
              : provider(entry.member)}{' '}
            · {offline ? '同步暂停' : labels[state?.status] || '正在连接'}
          </small>
        </div>
        <Button icon={alerts ? BellRing : Bell} title="完成提醒" onClick={bell} />
      </div>
      {offline && (
        <div role="alert" className="ph-error">
          <WifiOff size={16} />
          {offline}
        </div>
      )}
      {state?.group && state.team && (
        <section className="ph-team-progress" aria-label="团队执行进度">
          <div className="ph-team-progress-head">
            <b>团队执行进度</b>
            <small>
              {state.team.tasks.filter((t) => t.state === 'done').length} / {state.team.tasks.length} 项完成
            </small>
          </div>
          <ol>
            {state.team.tasks.map((task) => (
              <li key={task.id} data-state={task.state}>
                <i />
                <span className="cut">{task.title}</span>
                <small>
                  {state.memberNames?.[task.target] || provider(task.target)} · {taskLabels[task.state] || task.state}
                </small>
              </li>
            ))}
          </ol>
        </section>
      )}
      <div
        className="ph-stream"
        ref={pane}
        onScroll={(e) => {
          const p = e.currentTarget
          near.current = p.scrollHeight - p.scrollTop - p.clientHeight < 70
          showJump(!near.current)
        }}
      >
        {state?.more && (
          <Button className="ph-earlier" onClick={older}>
            加载更早消息
          </Button>
        )}
        {state?.messages.map((m) => {
          if (m.author === 'me')
            return (
              <div key={m.seq} className="ph-me">
                {m.body}
              </div>
            )
          const act = m.activity || (!running && m.seq === state.seq && state.activity)
          return (
            <div key={m.seq} className="ph-answer">
              <div className="ph-who">
                <Avatar id={m.author} />
                {state?.memberNames?.[m.author] || provider(m.author)}
                <small>{time(m.at)}</small>
              </div>
              {act && <ToolActivity activity={act} />}
              <Rich body={m.body} />
            </div>
          )
        })}
        {running && (
          <div className="ph-answer">
            <div className="ph-who">
              <Avatar id={state.group ? state.members?.[0] : entry.member} />
              {state.group ? '团队' : provider(entry.member)}
              <small>{state.group ? '团队执行中…' : '正在执行…'}</small>
            </div>
            <ToolActivity activity={state.activity} preview />
            {state.partial && <Rich body={state.partial} />}
          </div>
        )}
        {state && !running && state.messages.length === 0 && <small>还没有消息</small>}
      </div>
      {jump && <Button icon={ChevronDown} className="ph-jump" title="回到底部" onClick={bottom} />}
      <div className="ph-compose">
        {error && (
          <p className="ph-error" role="alert">
            {error}
          </p>
        )}
        {state?.write ? (
          <>
            <div className="ph-editor">
              <textarea
                value={draft}
                disabled={busy}
                onChange={(e) => type(e.target.value)}
                rows="2"
                maxLength={6000}
                aria-label="消息"
                placeholder={waiting ? '先写下一条消息…' : running ? '补充指令…' : '发送消息…'}
              />
              <div className="ph-actions">
                <small>
                  {waiting
                    ? '本轮回复结束后可发送'
                    : native
                      ? '原对话 · ' + provider(state.member)
                      : running
                        ? '补充将在下一轮发送'
                        : '当前 Harness 对话'}
                </small>
                {canStop && (
                  <Button
                    className="ph-stop"
                    icon={Square}
                    title="停止任务"
                    disabled={disabled}
                    onClick={() => ask(state.token)}
                  >
                    停止
                  </Button>
                )}
                <Button
                  className="ph-send"
                  icon={ArrowUp}
                  title={running && !waiting ? '补充指令' : '发送'}
                  disabled={disabled || waiting || !draft.trim()}
                  onClick={() => act('send', state.token)}
                />
              </div>
            </div>
          </>
        ) : (
          <small>{!state ? '正在同步…' : '仅查看 · 在 Mac 的手机连接中管理权限'}</small>
        )}
      </div>
      {confirm && (
        <Sheet title="停止当前任务？" close={() => ask('')}>
          <div className="ph-detail">
            <p>将停止「{entry.topic}」正在执行的这一轮。已完成的修改会保留。</p>
            <Button
              className="ph-stop"
              disabled={disabled || !canStop || state.token !== confirm}
              onClick={() => act('stop', confirm)}
            >
              确认停止
            </Button>
            <Button onClick={() => ask('')}>取消</Button>
          </div>
        </Sheet>
      )}
    </div>
  )
}
export function Phone() {
  const [list, set] = useState(),
    [selected, open] = useState(''),
    [error, fail] = useState(''),
    [sheet, show] = useState(false),
    [tip, say] = useState(''),
    [pulse, bump] = useState(0)
  const timer = useRef()
  const notice = (text) => {
    say(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => say(''), 4500)
  }
  const reload = () => bump((x) => x + 1)
  useEffect(() => {
    document.documentElement.dataset.theme = 'auto'
    const m = document.createElement('link')
    m.rel = 'manifest'
    m.href = '/phone/manifest.webmanifest'
    document.head.appendChild(m)
    const handler = (e) => {
      if (e.data?.room) {
        open(e.data.room)
        reload()
      }
    }
    navigator.serviceWorker?.addEventListener('message', handler)
    const change = () => {
      set(null)
      open('')
      reload()
    }
    window.addEventListener('hashchange', change)
    return () => {
      m.remove()
      navigator.serviceWorker?.removeEventListener('message', handler)
      window.removeEventListener('hashchange', change)
    }
  }, [])
  useEffect(() => {
    let live = true,
      timeout
    async function update() {
      let delay = 12000
      try {
        const token = location.hash.slice(1)
        if (token) {
          history.replaceState(null, '', '/phone/')
          if (token.startsWith('room=')) open(token.slice(5))
          else await phone('pair', { token })
        }
        const next = await phone('list')
        if (!live) return
        set(next)
        fail('')
        if (next.code) delay = 1200
        else if (next.rooms.length === 1 && !selected && pulse === 0) open(next.rooms[0].id)
      } catch (e) {
        if (live) {
          fail(e.status ? e.message : disconnected)
          if (e.status === 401) {
            delay = 0
            set(null)
            open('')
            return
          }
        }
        delay = 2500
      } finally {
        if (live && delay) timeout = setTimeout(update, delay)
      }
    }
    update()
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [pulse])
  const entry = list?.rooms?.find((r) => r.id === selected)
  async function subscribe() {
    try {
      if (list.subscribed) {
        await phone('notify', { sub: null })
        await (
          await navigator.serviceWorker?.getRegistration()
        )?.pushManager
          .getSubscription()
          .then((s) => s?.unsubscribe())
      } else {
        if (!window.Notification || !navigator.serviceWorker || !window.PushManager)
          throw Error('请先将此网页添加到主屏幕，再从主屏幕打开。')
        if ((await Notification.requestPermission()) !== 'granted') throw Error('请在系统设置中允许通知')
        await navigator.serviceWorker.register('/phone/sw.js')
        const reg = await navigator.serviceWorker.ready
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: list.push,
        })
        await phone('notify', { sub })
      }
      show(false)
      reload()
    } catch (e) {
      notice(e.message)
    }
  }
  return (
    <div className="ph-shell">
      {entry ? (
        <Session
          key={entry.id}
          entry={entry}
          back={() => {
            open('')
            reload()
          }}
          authLost={() => {
            set(null)
            open('')
            reload()
          }}
          bell={() => show(true)}
          alerts={list?.subscribed}
          notice={notice}
        />
      ) : (
        <div className="ph-home">
          <div className="ph-bar">
            <b>OK Harness</b>
            {list?.rooms && <Button icon={LogOut} title="解除配对" onClick={() => show('leave')} />}
          </div>
          {list?.rooms ? (
            <div className="ph-list">
              <h2>已配对对话</h2>
              {list.rooms.map((g) => (
                <Button key={g.id} onClick={() => open(g.id)}>
                  <Avatar id={g.member} />
                  <div className="ph-title">
                    <b className="cut">{g.topic}</b>
                    <small>
                      {provider(g.member)} · {g.write ? '可操作' : '仅查看'}
                    </small>
                  </div>
                </Button>
              ))}
              <small>在 Mac 的「手机连接」中添加其他对话。</small>
            </div>
          ) : (
            <div className="ph-pair">
              <ScanLine size={40} />
              <h2>{list?.code ? '在 Mac 上确认配对' : '连接你的 Mac'}</h2>
              {list?.code ? (
                <>
                  <strong>{list.code}</strong>
                  <p>核对两边的代码，在 Mac 上点「一致，允许配对」。</p>
                </>
              ) : (
                <p>打开 Mac 上的对话，点手机图标，扫描配对二维码。</p>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="ph-error">
              {error}
            </p>
          )}
        </div>
      )}
      {sheet && (
        <Sheet title={sheet === 'leave' ? '解除本机配对？' : '完成提醒'} close={() => show(false)}>
          <div className="ph-detail">
            {sheet === 'leave' ? (
              <Button
                onClick={async () => {
                  await phone('leave')
                  show(false)
                  location.reload()
                }}
              >
                解除配对
              </Button>
            ) : (
              <>
                <p>
                  <Check size={16} /> 打开此对话时，任务完成会在页面顶部提醒。
                </p>
                {list?.push ? (
                  <>
                    <small>
                      锁屏提醒只发送完成状态。iPhone 请先添加到主屏幕，在主屏幕应用内配对并允许通知。
                    </small>
                    <Button className="primary" onClick={subscribe}>
                      {list.subscribed ? '关闭系统通知' : '允许系统通知'}
                    </Button>
                  </>
                ) : (
                  <small>当前为局域网连接。锁屏推送需配置可信 HTTPS 中继。</small>
                )}
              </>
            )}
          </div>
        </Sheet>
      )}
      {tip && (
        <div role="status" className="ph-toast">
          {tip}
        </div>
      )}
    </div>
  )
}
