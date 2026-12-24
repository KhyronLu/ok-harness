import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  SquarePen,
  UsersRound,
  MessagesSquare,
  ArrowLeftRight,
  Pin,
  PinOff,
  Settings,
  Layers3,
  MessageCircle,
  MessageSquareText,
  CalendarDays,
  PanelLeft,
  PanelRight,
  Plus,
  ChevronRight,
  ChevronLeft,
  Pause,
  Play,
  Square,
  Bookmark,
  NotebookPen,
  FileText,
  Quote,
  RefreshCw,
  Pencil,
  Clock,
  Bot,
  UserRound,
  ArrowDown,
  Search,
  Smartphone,
} from 'lucide-react'
import {
  time,
  effortLabel,
  date,
  labels,
  api,
  Avatar,
  Button,
  Rich,
  PreviewContext,
  Clipboard,
  Model,
  kind,
  shown,
  directIds,
} from './common'
import { Phone } from './phone'
import { BrandMark } from './brand'
import { Changes, MemberPicker, TeamBar, TeamPlan, TeamTasks } from './team'
import { Forms } from './forms'
import { ProjectTree, ProjectDialog, ProjectSync, sources } from './projects'
import { Composer, rememberAccess, moveNewDraft } from './composer'
import { Connection, canStart, useClientStart } from './client-start'
import { NewChatProject } from './new-chat-project'
import { usePins, ExtensionLinks, Plugins, Routines } from './extensions'
import { Files } from './files'
import { ConfirmAccess } from './choices'
import './style.css'
import './chat.css'
import './discussion.css'
import { CodexApproval, Continuation, useHistoryFollow } from './follow'
import { HistoryActivity, ToolActivity } from './activity'
import { Divider } from './panes'
import './panes.css'
import { SelectionActions } from './selection'
import { Quoted, quoteLabel, validateDraft } from './quotes'
import { ReviewButton, Reviews } from './review'
import { SideChat } from './side-chat'
import { MessageResults } from './search'
import { NewVersion, ServiceNotice, useMatchingPage } from './status'
import { placeTurns, TurnChanges } from './turn-changes'
import './selection.css'
import { BrowserPane } from './browser'
import './browser.css'
import { MemorySheet } from './memory'
import { UsageCenter } from './usage-center'
import './theme.css'

function Pair({ login, error }) {
  return (
    <main className="pair">
      <form
        onSubmit={(ev) => {
          ev.preventDefault()
          login(ev.target.code.value.trim())
        }}
      >
        <h1>
          <BrandMark size={30} />
          OK Harness
        </h1>
        <h2>配对这台设备</h2>
        <p>
          在已登录窗口的「设置」里生成配对码，或在本机项目目录运行 <code>npm run pair</code>。
        </p>
        <input autoFocus name="code" required type="password" placeholder="一次性配对码" />
        {error && <p role="alert">{error}</p>}
        <button className="primary">配对并进入</button>
      </form>
    </main>
  )
}
const key = () => crypto.randomUUID()
const short = () => matchMedia('(max-width: 760px)').matches
const narrow = () => matchMedia('(max-width: 1100px)').matches
// One page or window, for as long as it is open.
const viewId = crypto.randomUUID()
const positions = new Map()
function App() {
  const pinned = usePins()
  const memoryOpen = useRef(null)
  const [data, setData] = useState(),
    [auth, setAuth] = useState('loading'),
    [error, setError] = useState(''),
    [theme, setTheme] = useState(localStorage.theme || 'dark')
  const [retryAccess, retry] = useState('')
  const [windowStatus, setWindowStatus] = useState(null)
  const [id, setId] = useState(localStorage.room || ''),
    [left, setLeft] = useState(!short()),
    [right, setRight] = useState(!narrow()),
    [modal, show] = useState(null)
  const [legacyMeetings, setLegacyMeetings] = useState(() => localStorage.meetingView === 'legacy')
  const [choice, setWho] = useState(''),
    [models, setModels] = useState({}),
    [efforts, setEfforts] = useState({}),
    [project, setProject] = useState(''),
    [query, search] = useState('')
  const [team, setTeamMode] = useState(false),
    [picked, setPicked] = useState([]),
    [discuss, setDiscuss] = useState(true),
    [lead, setLead] = useState('')
  const [pane, setPane] = useState(''),
    [seed, setSeed] = useState(null)
  const [request, setRequest] = useState()
  const preview = React.useCallback((item) => {
    setRequest({ ...item, key: key() })
    setPane('browser')
    if (narrow()) setRight(false)
    if (short()) setLeft(false)
  }, [])
  const [draftQuotes, setDraftQuotes] = useState({})
  const quoteController = useRef()
  const quotes = draftQuotes[id] || []
  const updateQuotes = (change) => setDraftQuotes((old) => ({ ...old, [id]: change(old[id] || []) }))
  const closeSide = () => {
    setPane('')
    setSeed(null)
    setRequest(null)
  }
  const details = () => {
    closeSide()
    setRight(true)
  }
  const openSide = (quote, text = '') => {
    setSeed(quote ? { quote, text, key: key() } : null)
    setPane('chat')
    if (narrow()) setRight(false)
    if (short()) setLeft(false)
  }
  const jump = (seq) => {
    const el = document.querySelector('.center [data-quote-source="' + seq + '"]')
    if (!el) return
    if (narrow()) closeSide()
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    el.animate([{ background: 'var(--tint)' }, { background: 'transparent' }], { duration: 1500 })
  }
  const ref = useRef(id),
    version = useRef(null),
    revision = useRef(0),
    timer = useRef(),
    messages = useRef([])
  const toast = (m) => {
    setError(m)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setError(''), 6000)
  }
  function select(next) {
    if (ref.current !== next) {
      setWindowStatus(null)
      closeSide()
      revision.current++
      version.current = null
      messages.current = []
    }
    ref.current = next
    setId(next)
    localStorage.room = next
    if (short()) setLeft(false)
    if (narrow()) setRight(false)
  }
  const load = async (wait, signal) => {
    const n = ++revision.current
    try {
      const snapshot = await api('state', {
        id: ref.current,
        since: messages.current.at(-1)?.seq || 0,
        revision: version.current,
        ...(wait ? { wait } : {}),
      }, signal)
      if (n !== revision.current || (snapshot.selected && snapshot.selected.id !== ref.current)) return
      if (snapshot.unchanged) {
        setAuth('yes')
        return true
      }
      version.current = snapshot.revision
      if (snapshot.selected) {
        // A file summary is attached to its reply after the reply was delivered.
        const late = snapshot.selected.changes || {}
        messages.current = messages.current
          .concat(snapshot.selected.messages)
          .map((m) => (late[m.seq] && late[m.seq].at !== m.changes?.at ? { ...m, changes: late[m.seq] } : m))
        snapshot.selected.messages = messages.current
      } else if (ref.current) select('')
      setData(snapshot)
      setAuth('yes')
      return true
    } catch (err) {
      if (signal?.aborted) return
      if (err.status === 401) setAuth('no')
      else setAuth('offline')
    }
  }
  async function login(token) {
    try {
      if (token) await api('pair', { token })
      setError('')
      await load()
    } catch (err) {
      setAuth('no')
      setError(err.message)
    }
  }
  useEffect(() => {
    const connect = () => {
      const token = location.hash.slice(1)
      history.replaceState(null, '', '/')
      login(token)
    }
    connect()
    window.addEventListener('hashchange', connect)
    const resize = () => {
      setLeft(!short())
      setRight(!narrow())
    }
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      window.removeEventListener('hashchange', connect)
    }
  }, [])
  useEffect(() => {
    if (auth === 'no' || auth === 'loading') return
    let stop = false,
      t
    const request = new AbortController()
    // The service answers as soon as something changes. Slow down only for a
    // hidden page or while the service cannot be reached.
    const loop = async () => {
      const ok = await load(!document.hidden, request.signal)
      if (!stop) t = setTimeout(loop, document.hidden ? 4500 : ok ? 30 : 1100)
    }
    loop()
    return () => {
      stop = true
      request.abort()
      clearTimeout(t)
    }
  }, [id, auth])
  // Tell the service which conversation is in front of the user, so it only
  // notifies about the others.
  useEffect(() => {
    if (auth !== 'yes' || !data?.local) return
    const report = () =>
      api('presence', { view: viewId, id, focused: !document.hidden && document.hasFocus() }).catch(() => {})
    report()
    const timer = setInterval(() => document.hasFocus() && report(), 20000)
    for (const type of ['focus', 'blur']) window.addEventListener(type, report)
    document.addEventListener('visibilitychange', report)
    return () => {
      clearInterval(timer)
      for (const type of ['focus', 'blur']) window.removeEventListener(type, report)
      document.removeEventListener('visibilitychange', report)
    }
  }, [auth, id, data?.local])
  // The Mac app opens the conversation of a clicked notification.
  useEffect(() => {
    const show = (ev) => typeof ev.detail === 'string' && select(ev.detail)
    window.addEventListener('okh-open', show)
    return () => window.removeEventListener('okh-open', show)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.theme = theme
  }, [theme])
  const [route, setRoute] = useState({})
  const clientStart = useClientStart()
  const available = data?.agents?.filter((a) => directIds.includes(a.id) && canStart(a))
  const initial = available?.find((a) => a.client || a.models?.length)?.id || available?.[0]?.id
  // A refresh must not silently redirect a draft to a different provider.
  useEffect(() => {
    if (!choice && initial && !data?.loading) setWho(initial)
  }, [choice, initial, data?.loading])
  const who = choice || initial || 'codex'
  const run = async (op, params = {}) => {
    const roomId = params.id ?? ref.current
    const original = op === 'original'
    const inspecting = original && params.command === 'inspectWindow'
    const round = { id: roomId, through: params.through }
    if (original || op === 'continuation') setWindowStatus(inspecting ? { ...round, checking: true } : null)
    let v
    try {
      v = await api(op, { id: roomId, key: key(), ...params })
    } catch (err) {
      if (original) {
        // A state poll can observe the in-flight lock. Refresh after errors
        // too, without replaying the send or resetting the composer.
        if (ref.current === roomId) {
          const code = r?.continuation?.channel === 'appServer' ? 'appServer' : err.windowCode
          err.shown = !!code || inspecting
          setWindowStatus(err.shown ? { ...round, code, message: err.message } : null)
        }
        await load()
      }
      throw err
    }
    if (inspecting && ref.current === roomId)
      setWindowStatus({ ...round, message: v.outcome === 'running' ? '已匹配原窗口，任务正在运行' : '已匹配原窗口，输入框为空' })
    if ((op === 'create' || op === 'post') && 'access' in params)
      rememberAccess(v.id, params.access, params.expectedMember || params.members?.[0])
    if (op === 'projectSync' && params.action === 'apply') {
      localStorage.projects = 'open'
      if (params.archives) for (const repo of v.repos) localStorage.setItem('archives:' + repo, 'yes')
    }
    if (op === 'handoff' || op === 'undoHandoff') rememberAccess(v.id, '')
    if (op === 'create' || op === 'importHistory' || (op === 'gemini' && params.action === 'connect')) {
      show(null)
      select(v.id)
    }
    await load()
    if (op === 'claudeCode' && params.action === 'off' && who === 'claude-code') setWho('')
    return v
  }
  const act = (...args) => run(...args).catch((err) => { if (!err.shown) toast(err.message) })
  const r = data?.selected?.id === id ? data.selected : null
  useMatchingPage(data)
  // Open a found message once its conversation is on the page.
  const target = useRef(null)
  const openMessage = (room, seq) => {
    target.current = { room, seq }
    positions.set(room, 0)
    if (room === id) {
      jump(seq)
      target.current = null
    } else select(room)
  }
  useEffect(() => {
    if (!r || target.current?.room !== r.id || !r.messages.some((m) => m.seq === target.current.seq)) return
    const { seq } = target.current
    target.current = null
    requestAnimationFrame(() => jump(seq))
  }, [r?.id, r?.messages.length])
  const follow = useHistoryFollow(auth === 'yes' && !data?.loading ? r : null)
  if (auth === 'no') return <Pair login={login} error={error} />
  if (!data || data.loading)
    return (
      <main className="pair">{auth === 'offline' ? '正在重新连接本机服务…' : '正在打开 OK Harness…'}</main>
    )
  const meeting = r?.kind === 'meeting'
  const mergedMeetings = !legacyMeetings
  const agent = (m) =>
    m === 'me'
      ? { id: 'me', name: '你' }
      : m === 'claude-history'
        ? { id: m, name: r?.origin?.client === 'cli' ? 'Claude Code' : 'Claude Desktop', historyOnly: true }
        : data.agents.find((a) => a.id === m) || { id: m, name: m }
  const open = (type, item) => {
    if (type === 'basic') {
      show(null)
      if (short()) setLeft(false)
      if (memoryOpen.current) memoryOpen.current()
      else toast('请先打开可以添加附件的对话')
      return
    }
    show({ type, item })
    if (short()) setLeft(false)
  }
  const fresh = (m = '', p = '', together = false) => {
    setWho(m)
    if (together) setTeam(true)
    else setTeamMode(false)
    setProject(p)
    select('')
    search('')
  }
  const compose = (p) => {
    fresh(agent(who).models?.length && shown(agent(who)) ? who : '', p.id)
    requestAnimationFrame(() => document.querySelector('.welcome textarea')?.focus())
  }
  const newDraft = (id) => 'new:' + (team ? 'team' : directIds.includes(who) ? 'models' : who) + ':' + id
  const chooseProject = (id) => {
    if (!moveNewDraft(newDraft(project), newDraft(id)))
      toast('已恢复目标项目的草稿，原草稿仍保留在之前的位置。')
    setProject(id)
    requestAnimationFrame(() => document.querySelector('.welcome textarea')?.focus())
  }
  const rooms = data.rooms.filter(
    (t) => !t.sideOf && t.topic.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const row = (t) => (
    <Button
      key={t.id}
      className={id === t.id ? 'selected' : ''}
      icon={t.pin ? Pin : t.group || (mergedMeetings && t.kind === 'meeting') ? MessagesSquare : t.kind === 'meeting' ? CalendarDays : MessageCircle}
      onClick={() => select(t.id)}
    >
      <span className="cut">{t.topic}</span>
      {t.kind === 'meeting' ? <i className={t.state} /> : <small>{date(t.updated)}</small>}
    </Button>
  )
  const section = (heading, items) =>
    items.length ? (
      <section>
        <h4>{heading}</h4>
        {items}
      </section>
    ) : null
  const groupable = (a) =>
    shown(a) &&
    (a.id !== 'claude-code' || data.local) &&
    ((directIds.includes(a.id) && !a.persona && (a.models?.length || a.installed)) ||
      (data.local &&
        a.persona &&
        a.role &&
        shown(agent(a.provider)) &&
        agent(a.provider).models?.some((m) => m.id === a.model)))
  const members = picked.filter((id) => data.agents.some((a) => a.id === id && groupable(a)))
  const setTeam = (on) => {
    if (on) {
      const pool = data.agents.filter(groupable).map((a) => a.id)
      const start = [...new Set([...(pool.includes(who) ? [who] : []), ...pool])].slice(0, 2)
      setPicked(start)
      setLead(start[0] || '')
    } else if (members[0]) setWho(members[0])
    setTeamMode(on)
  }
  const pick = (id) => {
    if (!team) {
      setWho(id)
      if (!agent(id).models && !agent(id).client) setProject('')
      return
    }
    const next = members.includes(id) ? members.filter((m) => m !== id) : [...members, id].slice(-4)
    setPicked(next)
    if (!next.includes(lead)) setLead(next[0] || '')
  }
  const send = async (body, options) => {
    if (r?.continuation?.mode === 'original' && r.continuation.followable) {
      toast('')
      const result = await run('original', {
        id: r.id, command: 'send', through: r.origin.through,
        expectedMember: options.expectedMember ?? r.members[0], body, quotes: options.quotes,
      })
      if (!result.echoed && r.continuation.channel !== 'appServer')
        toast(result.outcome === 'queued' ? '已在原窗口排队，等待回读' : '已提交，等待原会话回读，请勿重复发送')
      return result
    }
    if (r) return run('post', { id: r.id, body, continuation: r.continuation?.mode, ...options })
    if (team) {
      if (members.length < 2) throw new Error('群聊请至少选择两位成员')
      const { access, confirmFull, ...rest } = options
      return run('create', {
        ...rest,
        kind: 'meeting',
        group: true,
        topic: body.slice(0, 54),
        members,
        project,
        models,
        efforts,
        body,
        discuss,
        lead: members.includes(lead) ? lead : members[0],
      })
    }
    if (!data.agents.some((a) => a.id === who && canStart(a))) throw new Error('当前成员暂不可用，请重新选择')
    if (useDesktop) {
      const result = await clientStart.start({ source: who, project, body, model: models[who], effort: efforts[who] })
      if (!ref.current) select(result.id)
      await load()
      return result
    }
    return run('create', {
      topic: body.slice(0, 54),
      kind: 'chat',
      members: [who],
      project,
      models,
      efforts,
      body,
      ...options,
    })
  }
  const selected = agent(who)
  const useDesktop = !team && selected.client && (selected.clientOnly || (route[who] ?? selected.clientFirst))
  const providers = data.agents.filter(
    (x) => directIds.includes(x.id) && shown(x) && !x.persona && !x.external && x.models?.length,
  )
  const canHandoff =
    !!r && data.local && !meeting && !r.sideOf && [...directIds, 'claude-history'].includes(r.members[0])
  const native = r?.continuation?.mode === 'original' && r.continuation.followable
  const nativeModel = native && (r.continuation.choice || r.origin)
  const groupFrom =
    canHandoff && r.messages.length && providers.length >= 2
      ? (target) => {
          open('group', { fromRoom: id, through: r.messages.at(-1).seq, target })
        }
      : undefined
  const newChat = !id
  const projectName = data.projects.find((p) => p.id === r?.project)
  const originLabel = r?.origin?.client === 'cli'
    ? r.origin.source === 'claude' ? 'Claude Code' : sources[r.origin.source] + ' CLI'
    : sources[r?.origin?.source]
  const status = r?.reason === 'limit' ? '已达上限' : labels[r?.status]
  const showRight = right && !!r && !pane
  return (
    <PreviewContext.Provider value={preview}>
      <div className="app">
        {((short() && left) || (narrow() && (showRight || pane))) && (
          <div
            className="veil"
            onClick={() => {
              if (short()) setLeft(false)
              closeSide()
              setRight(false)
            }}
          />
        )}
        {left && (
          <nav>
            <Divider pane="nav" />
            <header>
              <h1>
                <BrandMark size={24} />
                OK Harness
              </h1>
              <Button
                icon={ChevronLeft}
                className="outline compact"
                title="收起侧栏"
                onClick={() => setLeft(false)}
              />
            </header>
            <div className="actions">
              <Button icon={SquarePen} className="new" onClick={() => fresh()}>
                新对话
              </Button>
              <div className="nav-together">
                <Button icon={MessagesSquare} onClick={() => fresh(who, project, true)}>
                  新群聊
                </Button>
                <Button icon={UsersRound} onClick={() => open('meeting')}>
                  新会议
                </Button>
              </div>
              <ExtensionLinks {...{ open, pinned, data }} />
            </div>
            <div className="navbody">
              {(data.rooms.length > 4 || data.projects.length > 0) && (
                <div className="search">
                  <Search size={16} />
                  <input placeholder="搜索标题和聊天内容" value={query} onChange={(ev) => search(ev.target.value)} />
                </div>
              )}
              {query.trim() && <MessageResults query={query} agent={agent} open={openMessage} />}
              {section('等待审批', data.rooms.filter((t) => t.awaitingApproval).map(row))}
              {section('置顶', rooms.filter((t) => t.pin).map(row))}
              <ProjectTree
                {...{ data, select, id, open, compose, run, toast, query, mergeMeetings: mergedMeetings }}
                activeProject={r?.project || (newChat ? project : '')}
              />
              <section>
                <h4>
                  Agent 与 Bot
                  <Button icon={Plus} title="新建本地 Bot" onClick={() => open('persona')} />
                </h4>
                {data.agents.filter(canStart).map((a) => (
                  <Button
                    key={a.id}
                    onClick={() => {
                      const prev = rooms.find((t) => t.kind === 'chat' && t.members[0] === a.id)
                      if (prev) select(prev.id)
                      else fresh(a.id)
                    }}
                    className={newChat && a.id === who ? 'selected' : ''}
                  >
                    <Avatar id={a.id} />
                    <span className="cut">{a.name}</span>
                  </Button>
                ))}
                {data.gemini && (
                  <Button title="连接 Gemini" onClick={() => open('gemini')}>
                    <Avatar id="gemini-mac" />
                    <span className="cut">Gemini</span>
                    <small>{data.geminiState === 'missing' ? '未安装' : '连接'}</small>
                  </Button>
                )}
                {data.desktop?.code === 'ready' && (
                  <Button onClick={() => open('settings', 'grok')}>
                    <RefreshCw size={16} />
                    <span className="cut">切换 Grok Bot</span>
                  </Button>
                )}
                {data.desktop &&
                  data.desktop.code !== 'ready' &&
                  (data.desktop.previous || data.desktop.code !== 'missing') && (
                    <Button onClick={() => open('settings', 'grok')}>
                      <Avatar id="grok-local" />
                      <span className="cut">
                        Grok Bot{data.desktop.previous && ' · ' + data.desktop.previous}
                      </span>
                      <small>
                        {data.desktop.code === 'preview' ? '预览中' : data.desktop.previous ? '重连' : '连接'}
                      </small>
                    </Button>
                  )}
              </section>
              {section(
                '群聊',
                rooms
                  .filter((t) => !t.pin && !t.project && (t.group || (mergedMeetings && t.kind === 'meeting')))
                  .map(row),
              )}
              {!mergedMeetings &&
                section('会议', rooms.filter((t) => !t.pin && !t.group && t.kind === 'meeting').map(row))}
              {section(
                '最近',
                rooms
                  .filter(
                    (t) =>
                      !t.pin &&
                      t.kind === 'chat' &&
                      (query || !data.projects.some((p) => p.id === t.project)),
                  )
                  .map(row),
              )}
            </div>
            <NewVersion release={data.release} act={act} />
            <footer>
              <Button icon={Settings} onClick={() => open('settings')}>
                设置
              </Button>
              <small>
                <i className={auth === 'offline' ? 'closed' : ''} />
                {auth === 'offline' ? '重连中' : data.checking ? '正在检测成员…' : '本机在线'}
              </small>
            </footer>
          </nav>
        )}
        <main className="center">
          <header>
            {!left && <Button icon={PanelLeft} title="打开侧栏" onClick={() => setLeft(true)} />}
            <h2 className="cut" title={r?.topic}>
              {newChat ? data.projects.find((p) => p.id === project)?.name || '新对话' : r?.topic}
            </h2>
            {meeting && !(r.group && r.state === 'open' && !r.active) && (
              <span className={'badge ' + r.state}>
                <i className={r.state} />
                {status}
              </span>
            )}
            <div className="spacer" />
            {r && (
              <>
                {data.local && !data.windows && !meeting && ['codex', 'antigravity'].includes(r.members[0]) && (
                  <Button icon={Smartphone} title="手机连接" onClick={() => open('phone')} />
                )}
                <Button icon={Pencil} className="minor" title="重命名" onClick={() => open('rename')} />
                <Button
                  icon={r.pin ? PinOff : Pin}
                  className="minor"
                  title={r.pin ? '取消置顶' : '置顶'}
                  onClick={() => act('pin')}
                />
                {r.group && r.state !== 'closed' && (
                  <Button
                    className="outline"
                    icon={FileText}
                    disabled={!!r.active}
                    title="结束群聊"
                    onClick={() => open('close')}
                  >
                    <span>结束群聊</span>
                  </Button>
                )}
                {meeting && !r.group && r.state !== 'closed' && (
                  <>
                    <Button
                      className="outline"
                      icon={r.state === 'paused' ? Play : Pause}
                      title={r.state === 'paused' ? '继续会议' : '暂停会议'}
                      onClick={() => act(r.state === 'paused' ? 'resume' : 'pause')}
                    >
                      <span>{r.state === 'paused' ? '继续会议' : '暂停会议'}</span>
                    </Button>
                    <Button className="primary" icon={Square} title="结束会议" onClick={() => open('close')}>
                      <span>结束会议</span>
                    </Button>
                  </>
                )}
                <Button
                  icon={MessageSquareText}
                  title="侧边聊天"
                  className={'side-toggle' + (pane === 'chat' ? ' selected' : '')}
                  aria-expanded={pane === 'chat'}
                  onClick={() => (pane === 'chat' ? closeSide() : openSide())}
                />
                <Button
                  icon={PanelRight}
                  title="会话详情"
                  className={showRight ? 'minor' : ''}
                  onClick={() => (pane ? details() : setRight(!right))}
                />
              </>
            )}
            {newChat && <Button icon={Settings} title="设置" onClick={() => open('settings')} />}
          </header>
          <ServiceNotice data={data} offline={auth === 'offline'} trouble={r?.trouble} />
          {newChat ? (
            <div className="welcome">
              {!initial && !data.agents.some((a) => a.id === who && canStart(a)) ? (
                <div className="hero welcome-connect">
                  <Avatar id="codex" />
                  <h3>连接第一个 Agent</h3>
                  <p>
                    打开并登录 Codex 或 Antigravity 桌面客户端，再重新检测。也可以安装官方 CLI。Claude Code
                    可以在设置中启用。{data.gemini && '只用 Gemini 时，连接 Mac 客户端即可。'}
                  </p>
                  <div>
                    <Button icon={RefreshCw} className="primary" onClick={() => act('refresh')}>
                      重新检测
                    </Button>
                    <Button icon={Settings} onClick={() => open('settings')}>
                      管理连接
                    </Button>
                    {data.gemini && <Button onClick={() => open('gemini')}>Gemini</Button>}
                  </div>
                </div>
              ) : (
                <>
                  <div className="hero">
                    <BrandMark size={44} className="hero-mark" />
                    <h3>{team ? '组一个 AI 小队' : '和 ' + selected.name + ' 聊聊'}</h3>
                    <p>
                      {team
                        ? '几位成员一起看同一个问题，讨论出方案后可以按分工把事情做完。'
                        : selected.role || '直接提问，或切到「群聊」让几位成员一起想。'}
                    </p>
                  </div>
                  <MemberPicker
                    agent={agent}
                    options={data.agents
                      .filter(canStart)
                      .map((a) => ({ a, disabled: team && !groupable(a) }))}
                    picked={team ? members : [who]}
                    {...{ team, setTeam, pick, lead, setLead, discuss, setDiscuss }}
                  />
                  {(team || !(selected.external || selected.persona || selected.desktop)) && (
                    <div className="start-pickers">
                      <NewChatProject
                        data={data}
                        value={project}
                        change={chooseProject}
                        create={() => show({ type: 'projectAdd', fromPicker: true })}
                      />
                      {!team && <Connection agent={selected} client={useDesktop} pending={clientStart.pending}
                        setClient={(on) => setRoute({ ...route, [who]: on })} />}
                      {team && (
                        <Button className="meetlink" onClick={() => open('group')}>
                          更多群聊选项
                        </Button>
                      )}
                    </div>
                  )}
                  <Composer
                    key={'new:' + (team ? 'team' : who) + ':' + project}
                    draftKey={newDraft(project)}
                    {...{ send, toast, agent, data, act, memoryOpen }}
                    team={team ? { members, discuss, lead } : null}
                    a={team ? agent(members[0] || who) : selected}
                    project={data.projects.find((p) => p.id === project)}
                    tune={{
                      client: useDesktop,
                      dashboard: data.local ? () => open('usage') : null,
                      providers: directIds.includes(who) ? providers : undefined,
                      handoff: (to, model, level) => {
                        setWho(to)
                        setModels({ ...models, [to]: model })
                        setEfforts({ ...efforts, [to]: level })
                      },
                      value: models[who],
                      effort: efforts[who],
                      change: (m, level) => {
                        setModels({ ...models, [who]: m })
                        setEfforts({ ...efforts, [who]: level })
                      },
                    }}
                  />
                </>
              )}
            </div>
          ) : (
            r && (
              <>
                {projectName && !r.origin && !r.contextSource && (
                  <div className="origin">
                    <small>
                      {projectName.offline
                        ? '项目已离线，请核对原目录后刷新'
                        : r.group
                          ? '本机项目 · 讨论只读，修改需确认'
                          : meeting
                            ? '本机项目 · 仅讨论，不读取项目文件'
                            : '本机项目 · 直连本机 Agent'}
                    </small>
                  </div>
                )}
                {r.geminiTitle && (
                  <div className="origin row">
                    <small className="cut" title={r.geminiTitle}>
                      Gemini · 文字将发送到「{r.geminiTitle}」
                    </small>
                    <Button onClick={() => open('gemini')}>重新连接</Button>
                  </div>
                )}
                {r.contextSource && (
                  <div className="origin row">
                    <small className="cut">来自「{r.contextSource.topic}」 · 原对话保留，群聊仅讨论</small>
                    <Button onClick={() => select(r.contextSource.id)}>查看原对话</Button>
                  </div>
                )}
                {r.members.includes('claude-code') && !data.codeEnabled && (
                  <div className="origin row">
                    <small>
                      {data.local
                        ? 'Claude Code 已停用，请在设置中检测登录并启用。'
                        : '请在本机继续 Claude Code 对话。'}
                    </small>
                    {data.local && <Button onClick={() => open('settings')}>成员与连接</Button>}
                  </div>
                )}
                {r.handoff ? (
                  <div className="origin row">
                    <small>由 {agent(r.members[0]).name} 接着答 · {r.origin ? '独立续写，原会话不变' : '发送时共享可用历史，访问权限已重置'}</small>
                    <Button onClick={() => act('undoHandoff')}>撤销切换</Button>
                  </div>
                ) : r.origin && (
                  <Continuation room={r} label={originLabel} {...{ follow, act, toast }}
                    canInspect={data.macWindowChecks}
                    status={windowStatus?.id === r.id && windowStatus.through === r.origin.through ? windowStatus : null}
                    settings={() => open('settings')} />
                )}
                <Timeline
                  key={id}
                  live={follow?.current}
                  {...{ r, agent, act, jump }}
                  local={data.local}
                  agents={data.agents}
                  quoteReview={(v) => {
                    const quote = {
                      key: v.id,
                      text: (agent(v.member).name + ' 的审查意见：\n' + v.body).slice(0, 9000),
                      comment: '请逐条核对这份审查意见，成立的就修改，不成立的说明理由。',
                      seq: v.seq,
                      parts: [],
                    }
                    if (quotes.some((q) => q.key === v.id)) return
                    const issue = validateDraft([...quotes, quote])
                    if (issue) return toast(issue)
                    updateQuotes((old) => [...old, quote])
                    document.querySelector('.center .box textarea')?.focus()
                  }}
                  saveMemory={data.local ? (body) => open('memory', body) : null}
                  picking={{
                    controller: quoteController,
                    quotes,
                    updateQuotes,
                    side: openSide,
                    toast,
                    send,
                    hidden:
                      !!modal || !!retryAccess || (narrow() && (showRight || !!pane)) || (short() && left),
                    canPost: r.state !== 'closed' && !r.readOnly,
                    canQuick: !r.continuation?.busy && !r.active && r.state === 'open' && !r.readOnly && !r.requestAccess && !r.group,
                    who: meeting ? '会议' : agent(r.members[0]).name,
                  }}
                />
                {r.continuation?.codex?.approval && (
                  <CodexApproval key={r.continuation.codex.approval.key} prompt={r.continuation.codex.approval}
                    id={r.id} act={act} />
                )}
                {r.usage?.history?.partial && !r.usage.preview && !r.active && (
                  <div className="origin">
                    <small>
                      上轮已节选 {r.usage.history.included} / {r.usage.history.total} 条
                      {r.usage.history.pinsOnly ? '重点' : '历史'}。
                      {!meeting && !r.usage.history.pinsOnly && '可将重要消息标为重点。'}
                    </small>
                  </div>
                )}
                {r.error && (
                  <div className="notice">
                    {r.error}
                    <Button
                      icon={RefreshCw}
                      onClick={() => (r.requestAccess === 'danger-full-access' ? retry(r.id) : act('resume'))}
                    >
                      {r.checkingDesktop ? '读取回复' : '重试'}
                    </Button>
                    <Button onClick={() => act('stop')}>取消</Button>
                  </div>
                )}
                {r.state === 'closed' ? (
                  <div className="notice">
                    {r.summarizing ? '正在整理纪要…' : r.group ? '群聊已结束' : '会议已结束'}
                    <Button icon={FileText} onClick={details}>
                      查看纪要
                    </Button>
                  </div>
                ) : (
                  <>
                    {r.reason && !r.error && (
                      <div className="notice">
                        {!meeting && (
                          <>
                            <Button
                              onClick={() =>
                                r.requestAccess === 'danger-full-access' ? retry(r.id) : act('resume')
                              }
                            >
                              继续回复
                            </Button>
                            <Button onClick={() => act('stop')}>取消</Button>
                          </>
                        )}
                        {r.reason === 'limit'
                          ? '已达轮次上限，继续可增加 ' + data.limit + ' 轮。'
                          : r.reason === 'restart'
                            ? '服务重新启动，已暂停。'
                            : '已暂停，当前发言完成后停止。'}
                      </div>
                    )}
                    {r.group && (
                      <TeamBar
                        {...{ r, data, agent, act }}
                        plan={(options) => open('teamPlan', options)}
                      />
                    )}
                    <Composer
                      key={id + (meeting ? '' : r.members[0])}
                      draftKey={id}
                      {...{ send, toast, r, agent, act, data, quotes, updateQuotes, memoryOpen }}
                      editQuote={(q) => quoteController.current?.edit(q)}
                      project={projectName}
                      a={agent(r.members[0])}
                      tune={{
                        dashboard: data.local ? () => open('usage', id) : null,
                        value: native ? nativeModel.model : r.models[r.members[0]],
                        effort: native ? nativeModel.effort : r.efforts?.[r.members[0]],
                        continuing: true,
                        providers: canHandoff ? providers : undefined,
                        handoff: (member, model, effort) =>
                          act('handoff', { member, model, effort, from: r.members[0] }),
                        groupFrom,
                        change: (model, effort) =>
                          native
                            ? act('continuation', {
                                id: r.id,
                                through: r.origin.through,
                                expectedMember: r.members[0],
                                mode: r.continuation.tunable ? 'original' : 'independent',
                                model,
                                effort,
                              })
                            : act('model', { member: r.members[0], model, effort }),
                      }}
                      controls={
                        r.group ? (
                          r.active ? (
                            <small className="group-progress" role="status">
                              {r.phase
                                ? {
                                    answers: '1/3 独立回答',
                                    review: '2/3 交叉互评',
                                    synthesis: '3/3 汇总分工',
                                    work: '按分工执行',
                                    verify: '验收',
                                  }[r.phase]
                                : r.responding?.length + ' 位正在回复'}
                            </small>
                          ) : r.groupSpeakers?.length >= 2 ? (
                            <Button
                              className="review"
                              icon={ArrowLeftRight}
                              title="互评"
                              onClick={() => act('round')}
                            >
                              互评
                            </Button>
                          ) : (
                            <small className="group-progress">同题独立回答</small>
                          )
                        ) : (
                          meeting && (
                            <>
                              {!r.active &&
                                !r.queue.length &&
                                r.state === 'open' &&
                                r.members.some((m) => !agent(m).external) && (
                                  <Button icon={Play} onClick={() => act('round')}>
                                    下一轮
                                  </Button>
                                )}
                              <small>
                                第 {r.round} / {r.limit} 轮
                              </small>
                            </>
                          )
                        )
                      }
                    />
                  </>
                )}
              </>
            )
          )}
        </main>
        {pane === 'browser' && r && request && (
          <BrowserPane request={request} close={closeSide} room={r.id} toast={toast} />
        )}
        {pane === 'chat' && r && (
          <SideChat
            key={id}
            parent={r}
            {...{ data, seed, agent, toast, jump }}
            close={closeSide}
            refresh={load}
          />
        )}
        {showRight && (
          <aside>
            <Divider pane="details" />
            <header>
              <h2>{r.group ? '群聊详情' : meeting ? '会议详情' : '对话详情'}</h2>
              <Button icon={ChevronRight} title="收起详情" onClick={() => setRight(false)} />
            </header>
            <div className="sidebody">
              <div className="mobileActions">
                <Button icon={Pencil} onClick={() => open('rename')}>
                  重命名
                </Button>
                <Button icon={r.pin ? PinOff : Pin} onClick={() => act('pin')}>
                  {r.pin ? '取消置顶' : '置顶'}
                </Button>
              </div>
              <section>
                <div className="meta">
                  <Layers3 />
                  关联项目 <b className="cut">{projectName?.name || '未关联'}</b>
                  <Clock />
                  开始时间{' '}
                  <b>
                    {date(r.created)} {time(r.created)}
                  </b>
                  {meeting && (
                    <>
                      <UserRound />
                      主持人 <b>{agent(r.host).name}</b>
                    </>
                  )}
                </div>
              </section>
              <section>
                <h3>
                  成员 <small>{r.members.length + 1}</small>
                  {groupFrom && (
                    <Button
                      icon={MessagesSquare}
                      disabled={!!r.active || !!r.queue.length}
                      onClick={() => groupFrom()}
                    >
                      建群讨论
                    </Button>
                  )}
                  {meeting && r.state !== 'closed' && (!r.group || (!r.active && r.members.length < 4)) && (
                    <Button icon={Plus} onClick={() => open('invite')}>
                      邀请成员
                    </Button>
                  )}
                </h3>
                {['me', ...r.members].map((m) => {
                  const a = agent(m)
                  return (
                    <div className="member" key={m}>
                      <Avatar id={m} />
                      <div>
                        <b>{a.name}</b>
                        <small>{a.historyOnly ? '本机历史' : m === r.host ? '主持人' : kind(a)}</small>
                        {meeting && a.models?.length > 0 && r.state !== 'closed' && (
                          <Model
                            agent={a}
                            value={r.models[m]}
                            disabled={!!r.active}
                            effort={r.efforts?.[m]}
                            change={(model, effort) => act('model', { member: m, model, effort })}
                          />
                        )}
                      </div>
                      {a.historyOnly ? (
                        <small>只读</small>
                      ) : (
                        <small>
                          <i className={r.state === 'closed' ? 'closed' : r.waiting[m] ? 'paused' : ''} />
                          {r.state === 'closed'
                            ? '已结束'
                            : m === 'me'
                              ? '在线'
                              : r.active === m || r.responding?.includes(m)
                                ? '正在回复'
                                : r.queue.includes(m)
                                  ? '待发言'
                                  : r.waiting[m]
                                    ? labels[r.waiting[m].status]
                                    : '空闲'}
                        </small>
                      )}
                    </div>
                  )
                })}
                {r.waiting.claude && (
                  <small>等待 Claude Desktop。请在 Claude Desktop 中让它查看这场会议。</small>
                )}
              </section>
              {r.group && (
                <section>
                  <h3>团队任务</h3>
                  <TeamTasks {...{ r, agent }} act={data.local ? act : undefined} />
                </section>
              )}
              <section>
                <h3>
                  待办与外部任务
                  <Button icon={Plus} onClick={() => open('task')}>
                    添加任务
                  </Button>
                </h3>
                {r.historyRun && (
                  <div className="task">
                    <small>{r.historyRun.label} · 只读</small>
                    {r.historyRun.result && <Rich body={r.historyRun.result} />}
                  </div>
                )}
                {!r.historyRun && !r.tasks.length && <small>暂无待办</small>}
                {r.tasks.map((t) => (
                  <div className="task" key={t.id}>
                    <div className="row">
                      {t.kind === 'note' && (
                        <input
                          type="checkbox"
                          checked={t.state === 'completed'}
                          onChange={() => act('toggle', { taskId: t.id })}
                        />
                      )}
                      <span>{t.title}</span>
                      <small>{labels[t.state] || t.state}</small>
                    </div>
                    {t.kind !== 'note' && (
                      <small>
                        {agent(t.target).name} {t.notice && labels[t.notice]}
                      </small>
                    )}
                    {t.kind === 'history' && <small>{t.historyLabel} · 只读</small>}
                    {t.kind === 'relay' && <Button onClick={() => open('thread', t)}>任务讨论</Button>}
                    {t.error && <div className="task-error">{t.error}</div>}
                    {t.result && <Rich body={t.result} />}
                  </div>
                ))}
              </section>
              {meeting && (
                <section>
                  <h3>
                    <FileText size={18} />
                    {r.group ? '群聊纪要' : '会议纪要'}
                    {r.summary && (
                      <Button icon={Pencil} onClick={() => open('minutes')}>
                        编辑
                      </Button>
                    )}
                  </h3>
                  {r.summary ? (
                    <>
                      <Rich body={r.summary} />
                      {r.summary
                        .split('\n')
                        .filter((l) => /^\s*[-*] \[ \]/.test(l))
                        .map((l, i) => (
                          <Button
                            className="todo"
                            key={i}
                            icon={Plus}
                            onClick={() => open('task', { title: l.replace(/^\s*[-*] \[ \]\s*/, '') })}
                          >
                            {l.replace(/^\s*[-*] \[ \]\s*/, '')}
                          </Button>
                        ))}
                      <Clipboard body={r.summary} />
                    </>
                  ) : (
                    <small>{r.summarizing ? '整理中…' : '结束后生成结论、分歧和待办'}</small>
                  )}
                </section>
              )}
            </div>
          </aside>
        )}
        {retryAccess && retryAccess === r?.id && (
          <ConfirmAccess
            project={projectName?.name}
            close={() => retry('')}
            confirm={() => {
              retry('')
              act('resume', { confirmFull: true })
            }}
          />
        )}
        {modal &&
          (modal.type === 'plugins' ? (
            <Plugins {...{ data, open, pinned }} close={() => show(null)} />
          ) : modal.type === 'routines' ? (
            <Routines {...{ data, select }} project={r?.project || project} close={() => show(null)} />
          ) : modal.type === 'memory' ? (
            <MemorySheet close={() => show(null)} initial={projectName?.name || ''} saveText={modal.item} />
          ) : modal.type === 'usage' ? (
            <UsageCenter close={() => show(null)} room={r?.id} initialRoom={modal.item} />
          ) : modal.type === 'teamPlan' && r ? (
            <TeamPlan {...{ r, data, agent, run }} initial={modal.item} close={() => show(null)} />
          ) : modal.type === 'projectSync' ? (
            <ProjectSync {...{ run, data, toast }} close={() => show(null)}
              cancel={() => show(modal.fromSettings ? { type: 'settings' } : null)} />
          ) : ['project', 'projectAdd'].includes(modal.type) ? (
            <ProjectDialog
              item={modal.item}
              {...{ data, show, run, toast }}
              compose={modal.fromPicker ? (p) => chooseProject(p.id) : compose}
            />
          ) : (
            <Forms
              key={modal.type}
              {...{
                modal,
                show,
                data,
                r,
                run,
                agent,
                theme,
                changeTheme: setTheme,
                mergedMeetings,
                changeMeetingView: (merged) => {
                  localStorage.meetingView = merged ? 'merged' : 'legacy'
                  setLegacyMeetings(!merged)
                },
                project: ['meeting', 'group'].includes(modal.type)
                  ? modal.item?.fromRoom
                    ? r?.project || ''
                    : modal.item?.id || r?.project || project
                  : project,
                select,
                toast,
              }}
            />
          ))}
        {error && (
          <div
            className="toast"
            role={/^已(复制|切到|同步|保存|添加|开启|取消)/.test(error) ? 'status' : 'alert'}
          >
            {error}
          </div>
        )}
      </div>
    </PreviewContext.Provider>
  )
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
function Timeline({ r, live, agent, agents, act, picking, jump, saveMemory, quoteReview, local }) {
  const canReview = local && r.kind === 'chat' && !r.group && !r.sideOf && r.state !== 'closed'
  const reviewBusy =
    !!r.active || !!r.queue?.length || !!r.continuation?.codex || r.reviews?.some((v) => v.state === 'running')
  const turns = placeTurns(r.messages, r.turns)
  const expandedTools = useRef(null)
  const expandedHistory = useRef(null)
  const ref = useRef(),
    [down, set] = useState(false)
  const remember = React.useCallback(() => {
    const el = ref.current
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 55
    positions.set(r.id, bottom ? -1 : el.scrollTop)
    set(!bottom)
  }, [r.id])
  const revealHistory = React.useCallback(
    (section) => {
      const el = ref.current
      if (!el || !section) return
      const viewport = el.getBoundingClientRect()
      const box = section.getBoundingClientRect()
      // Don't take the reader back if they scrolled away during the async lookup.
      if (box.top < viewport.top - 1 || box.top >= viewport.bottom) return
      const amount = Math.min(box.top - viewport.top - 8, box.bottom - viewport.bottom + 12)
      if (amount > 0) el.scrollTop += amount
      // Update synchronously, before ResizeObserver tries to follow the last message.
      remember()
    },
    [remember],
  )
  useLayoutEffect(() => {
    const el = ref.current
    const last = positions.get(r.id) ?? -1
    el.scrollTop = last < 0 ? el.scrollHeight : last
    remember()
  }, [r.messages.length, r.partial, r.summary, r.active, live?.version])
  useLayoutEffect(() => {
    const el = ref.current
    const observer = new ResizeObserver(() => {
      if (positions.get(r.id) === -1) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [r.id])
  return (
    <div className="timeline" ref={ref} onScroll={remember}>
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
        {r.messages.map((m, index) => {
          const mine = m.author === 'me',
            group = r.kind === 'meeting' || r.mixed || !!r.handoff
          const marked = r.contextPins?.includes(m.seq)
          const original =
            local &&
            ['codex', 'antigravity', 'claude'].includes(r.origin?.source) &&
            r.origin.id &&
            m.seq <= r.origin.through
          const next = r.messages[index + 1]
          return (
            <React.Fragment key={m.seq}>
              <div className={'message ' + (mine ? 'mine' : 'answer') + (group ? ' group' : '')} key={m.seq}>
                {group && !mine && <Avatar id={m.author} />}
                <div className="message-content">
                  {mine && m.steered && <small className="note-tag">已加入正在进行的回复</small>}
                  {mine && m.note && <small className="note-tag">补充说明 · 交给接下来的成员</small>}
                  {group && !mine && (
                    <div className="speaker">
                      <b>{agent(m.author).name}</b>
                      <small>
                        {r.group
                          ? [
                              m.phase === 'work'
                                ? '执行 · ' + (m.task || '分工')
                                : m.phase === 'verify'
                                  ? '验收'
                                  : m.phase === 'synthesis'
                                ? '汇总分工'
                                : m.phase === 'review'
                                  ? '交叉互评'
                                  : m.phase === 'answers'
                                    ? '独立回答'
                                    : m.review
                                      ? '互评'
                                      : '第 ' + m.round + ' 轮',
                              agent(m.author).models?.find((x) => x.id === m.model)?.label || m.model,
                              m.effort && effortLabel(m.effort),
                            ]
                              .filter(Boolean)
                              .join(' · ')
                          : m.author === 'claude-history'
                            ? '历史记录'
                            : m.author === r.host
                              ? '主持人'
                              : kind(agent(m.author))}
                      </small>
                    </div>
                  )}
                  {!mine && original && (
                    <HistoryActivity
                      room={r.id}
                      expanded={expandedHistory}
                      anchor={r.messages[index - 1]?.seq}
                      seq={m.seq}
                      onReveal={revealHistory}
                      live={live?.through === m.seq ? live.activity : null}
                    />
                  )}
                  {!mine && (
                    <ToolActivity
                      data={m}
                      keepOpen={
                        m.turn && m.turn === expandedTools.current?.turn ? expandedTools.current.index : false
                      }
                    />
                  )}
                  <div className="message-body" data-quote-source={m.seq}>
                    <Quoted quotes={m.quotes} jump={jump} />
                    <Files room={r.id} files={m.files} />
                    {m.references?.map((item, i) => (
                      <HistoryReference key={i} item={item} />
                    ))}
                    {m.body && <Rich body={m.body} />}
                  </div>
                  {turns.get(m.seq)?.map((turn) => (
                    <TurnChanges key={turn.id} turn={turn} act={act} disabled={reviewBusy || r.work?.state === 'running'} />
                  )) || (m.changes && <Changes changes={m.changes} />)}
                  {canReview && !mine && (
                    <Reviews
                      reviews={(r.reviews || []).filter((v) => v.seq === m.seq)}
                      {...{ agent, act }}
                      quote={quoteReview}
                    />
                  )}
                  {canReview && !mine && !next && !r.active && !r.reviews?.some((v) => v.seq === m.seq && v.state === 'running') && (
                    <ReviewButton
                      m={{ seq: m.seq, author: m.author === 'claude-history' ? 'claude-code' : m.author }}
                      {...{ agents, act }}
                      prominent={!!(m.changes?.count || turns.get(m.seq)?.some((t) => t.count))}
                      disabled={reviewBusy}
                    />
                  )}
                  <div className={'byline' + (marked ? ' marked' : '')}>
                    <small>{time(m.at)}</small>
                    <Clipboard
                      body={[
                        ...(m.quotes || []).map(quoteLabel),
                        ...(m.references || []).map((ref) =>
                          ref.kind === 'file'
                            ? ref.name
                            : [ref.excerpt, ref.comment].filter(Boolean).join('\n'),
                        ),
                        m.body,
                      ]
                        .filter(Boolean)
                        .join('\n\n')}
                    />
                    {saveMemory && m.body && (
                      <Button
                        title="保存到 Basic Memory"
                        icon={NotebookPen}
                        onClick={() => saveMemory(m.body)}
                      />
                    )}
                    {r.kind === 'chat' && (
                      <Button
                        icon={Bookmark}
                        aria-pressed={!!marked}
                        title={marked ? '取消重点' : '标记为上下文重点'}
                        onClick={() => act('contextPin', { seq: m.seq })}
                      />
                    )}
                  </div>
                </div>
              </div>
              {original && !next && live?.through === m.seq && live.trailing && (
                <ToolActivity activity={live.trailing} source={'after-' + m.seq} preview />
              )}
              {original && mine && (!next || next.author === 'me' || next.seq > r.origin.through) && (
                <HistoryActivity
                  room={r.id}
                  expanded={expandedHistory}
                  anchor={m.seq}
                  seq={m.seq}
                  onReveal={revealHistory}
                  live={live?.through === m.seq ? live.activity : null}
                />
              )}
            </React.Fragment>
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
                    ? '正在执行「' + (r.work?.tasks.find((t) => t.state === 'running')?.title || '分工') + '」…'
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
createRoot(document.getElementById('root')).render(location.pathname === '/phone/' ? <Phone /> : <App />)
