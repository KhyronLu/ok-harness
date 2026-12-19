import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  SquarePen,
  UsersRound,
  Pin,
  PinOff,
  Settings,
  Layers3,
  MessageCircle,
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
  FileText,
  RefreshCw,
  Pencil,
  Clock,
  Bot,
  UserRound,
  ArrowDown,
  Search,
  GitFork,
  CircleCheck,
} from 'lucide-react'
import {
  time,
  date,
  labels,
  api,
  Avatar,
  Button,
  Rich,
  Clipboard,
  Project,
  Model,
  kind,
  shown,
} from './common'
import { Forms } from './forms'
import { Collaboration } from './collaboration'
import { ProjectTree, ProjectDialog } from './projects'
import { Composer, rememberAccess } from './composer'
import { Files } from './files'
import { ConfirmAccess } from './choices'
import './style.css'
import './chat.css'

function Pair({ login, error }) {
  return (
    <main className="pair">
      <form
        onSubmit={(ev) => {
          ev.preventDefault()
          login(ev.target.code.value.trim())
        }}
      >
        <h1>OK Harness</h1>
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
const positions = new Map()
function App() {
  const [data, setData] = useState(),
    [auth, setAuth] = useState('loading'),
    [error, setError] = useState(''),
    [theme, setTheme] = useState(localStorage.theme || 'dark')
  const [retryAccess, retry] = useState('')
  const [id, setId] = useState(localStorage.room || ''),
    [left, setLeft] = useState(!short()),
    [right, setRight] = useState(!narrow()),
    [modal, show] = useState(null)
  const [who, setWho] = useState('codex'),
    [models, setModels] = useState({}),
    [efforts, setEfforts] = useState({}),
    [project, setProject] = useState(''),
    [query, search] = useState('')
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
  const load = async () => {
    const n = ++revision.current
    try {
      const snapshot = await api('state', {
        id: ref.current,
        since: messages.current.at(-1)?.seq || 0,
        revision: version.current,
      })
      if (n !== revision.current || (snapshot.selected && snapshot.selected.id !== ref.current)) return
      if (snapshot.unchanged) {
        setAuth('yes')
        return
      }
      version.current = snapshot.revision
      if (snapshot.selected) {
        messages.current = messages.current.concat(snapshot.selected.messages)
        snapshot.selected.messages = messages.current
      } else if (ref.current) select('')
      setData(snapshot)
      setAuth('yes')
    } catch (err) {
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
    const loop = async () => {
      await load()
      if (!stop) t = setTimeout(loop, document.hidden ? 4500 : 1100)
    }
    loop()
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [id, auth])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.theme = theme
  }, [theme])
  const run = async (op, params = {}) => {
    const v = await api(op, { id: ref.current, key: key(), ...params })
    if ((op === 'create' || op === 'post') && 'access' in params) rememberAccess(v.id, params.access)
    if (op === 'create' || op === 'importHistory') select(v.id)
    await load()
    return v
  }
  const act = (...args) => run(...args).catch((err) => toast(err.message))
  if (auth === 'no') return <Pair login={login} error={error} />
  if (!data || data.loading)
    return (
      <main className="pair">{auth === 'offline' ? '正在重新连接本机服务…' : '正在打开 OK Harness…'}</main>
    )
  const r = data.selected?.id === id ? data.selected : null
  const meeting = r?.kind === 'meeting'
  const agent = (m) =>
    m === 'me' ? { id: 'me', name: '你' } : data.agents.find((a) => a.id === m) || { id: m, name: m }
  const open = (type, item) => {
    show({ type, item })
    if (short()) setLeft(false)
  }
  const fresh = (m = 'codex', p = '') => {
    setWho(m)
    setProject(p)
    select('')
    search('')
  }
  const compose = (p) => {
    fresh(agent(who).native && !agent(who).bot ? who : 'codex', p.id)
    requestAnimationFrame(() => document.querySelector('.welcome textarea')?.focus())
  }
  const rooms = data.rooms.filter((t) => t.topic.toLowerCase().includes(query.trim().toLowerCase()))
  const row = (t) => (
    <Button
      key={t.id}
      className={id === t.id ? 'selected' : ''}
      icon={t.pin ? Pin : t.kind === 'meeting' ? CalendarDays : MessageCircle}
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
  const send = async (body, options) => {
    if (r) return run('post', { body, ...options })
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
  const newChat = !id
  const projectName = data.projects.find((p) => p.id === r?.project)
  const status = r?.reason === 'limit' ? '已达上限' : labels[r?.status]
  const showRight = right && !!r
  const canTeam =
    !!projectName?.branch &&
    !projectName.folder &&
    r?.members.some((m) => agent(m).models) &&
    data.agents.some((a) => a.native && a.models)
  const runningTeam = ['running', 'summarizing'].includes(r?.collaboration?.state)
  return (
    <div className="app">
      {((short() && left) || (narrow() && showRight)) && (
        <div
          className="veil"
          onClick={() => {
            if (short()) setLeft(false)
            setRight(false)
          }}
        />
      )}
      {left && (
        <nav>
          <header>
            <h1>OK Harness</h1>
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
            <Button icon={UsersRound} onClick={() => open('meeting')}>
              新会议
            </Button>
          </div>
          <div className="navbody">
            {(data.rooms.length > 4 || data.projects.length > 0) && (
              <div className="search">
                <Search size={16} />
                <input placeholder="搜索会话" value={query} onChange={(ev) => search(ev.target.value)} />
              </div>
            )}
            {section('置顶', rooms.filter((t) => t.pin).map(row))}
            <ProjectTree
              {...{ data, select, id, open, compose, run, toast, query }}
              activeProject={r?.project || (newChat ? project : '')}
            />
            <section>
              <h4>
                Agent 与 Bot
                <Button icon={Plus} title="新建本地 Bot" onClick={() => open('persona')} />
              </h4>
              {data.agents.filter(shown).map((a) => (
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
              {data.desktop && !['ready', 'missing'].includes(data.desktop.code) && (
                <Button onClick={() => open('settings')}>
                  <Avatar id="grok-local" />
                  <span className="cut">Grok Bot</span>
                  <small>连接</small>
                </Button>
              )}
            </section>
            {section('会议', rooms.filter((t) => !t.pin && t.kind === 'meeting').map(row))}
            {section(
              '最近',
              rooms
                .filter(
                  (t) =>
                    !t.pin && t.kind === 'chat' && (query || !data.projects.some((p) => p.id === t.project)),
                )
                .map(row),
            )}
          </div>
          <footer>
            <Button icon={Settings} onClick={() => open('settings')}>
              设置
            </Button>
            <small>
              <i className={auth === 'offline' ? 'closed' : ''} />
              {auth === 'offline' ? '重连中' : '本机在线'}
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
          {meeting && (
            <span className={'badge ' + r.state}>
              <i className={r.state} />
              {status}
            </span>
          )}
          <div className="spacer" />
          {r && (
            <>
              {canTeam && (
                <Button
                  icon={GitFork}
                  className="outline"
                  title="Orca 协同执行"
                  onClick={() =>
                    runningTeam
                      ? setRight(true)
                      : open(
                          'collaborate',
                          r.members.find((m) => agent(m).models),
                        )
                  }
                >
                  <span>{runningTeam ? '协作进度' : '协同执行'}</span>
                </Button>
              )}
              <Button icon={Pencil} className="minor" title="重命名" onClick={() => open('rename')} />
              <Button
                icon={r.pin ? PinOff : Pin}
                className="minor"
                title={r.pin ? '取消置顶' : '置顶'}
                onClick={() => act('pin')}
              />
              {meeting && r.state !== 'closed' && (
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
                icon={PanelRight}
                title="会话详情"
                className={showRight ? 'minor' : ''}
                onClick={() => setRight(!right)}
              />
            </>
          )}
          {newChat && <Button icon={Settings} title="设置" onClick={() => open('settings')} />}
        </header>
        {newChat ? (
          <div className="welcome">
            <div className="hero">
              <Avatar id={who} />
              <h3>和 {selected.name} 聊聊</h3>
              <p>{selected.role || '直接提问，或邀请多个成员一起讨论。'}</p>
            </div>
            <div className="start-pickers">
              <select
                aria-label="对话成员"
                value={who}
                onChange={(ev) => {
                  const next = ev.target.value
                  setWho(next)
                  if (!agent(next).native) setProject('')
                }}
              >
                {data.agents.filter(shown).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              {!selected.external && !selected.persona && !selected.desktop && (
                <Project data={data} value={project} change={setProject} />
              )}
            </div>
            <Composer
              key={'new:' + who + ':' + project}
              draftKey={'new:' + who + ':' + project}
              {...{ send, toast, agent, data, act }}
              a={selected}
              project={data.projects.find((p) => p.id === project)}
              tune={{
                value: models[who],
                effort: efforts[who],
                change: (m, level) => {
                  setModels({ ...models, [who]: m })
                  setEfforts({ ...efforts, [who]: level })
                },
              }}
            />
            <Button className="meetlink" icon={UsersRound} onClick={() => open('meeting')}>
              新会议
              <ChevronRight size={15} />
            </Button>
          </div>
        ) : (
          r && (
            <>
              {r.switchFrom ? (
                <div className="origin row">
                  <small>已切换模型设置。下次使用 Orca 时将带上最近对话，开启新会话。</small>
                  <Button onClick={() => act('keepSession')}>撤销切换</Button>
                </div>
              ) : (
                r.origin && (
                  <div className="origin row">
                    <small>
                      {r.origin.source === 'codex'
                        ? 'Codex 历史 · 续写保存在这里，原会话保持不变'
                        : 'Orca 项目会话 · 由 Orca 管理时在原会话续写'}
                      {r.origin.limited ? ' · 仅显示最近记录' : ''}
                    </small>
                    {r.origin.source === 'codex' &&
                      data.local &&
                      !r.active &&
                      !r.sessions.codex &&
                      (r.messages.at(-1)?.seq || 0) === r.origin.through && (
                        <Button
                          title="同步 Codex 原会话"
                          icon={RefreshCw}
                          onClick={async () => {
                            const v = await act('syncHistory')
                            if (v) toast(v.added ? '已同步 ' + v.added + ' 条消息' : '已是最新记录')
                          }}
                        >
                          同步
                        </Button>
                      )}
                  </div>
                )
              )}
              <Timeline key={id} {...{ r, agent, act }} />
              {r.usage?.history?.partial && !r.usage.preview && !r.active && (
                <div className="origin">
                  <small>
                    上轮已节选 {r.usage.history.included} / {r.usage.history.total}{' '}
                    条历史。可将重要消息标为重点。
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
                    {r.checkingDesktop || r.checkingOrca ? '读取回复' : '重试'}
                  </Button>
                  <Button onClick={() => act('stop')}>取消</Button>
                </div>
              )}
              {r.state === 'closed' ? (
                <div className="notice">
                  {r.summarizing ? '正在整理纪要…' : '会议已结束'}
                  <Button icon={FileText} onClick={() => setRight(true)}>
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
                  <Composer
                    key={id}
                    draftKey={id}
                    {...{ send, toast, r, agent, act, data }}
                    project={projectName}
                    a={agent(r.members[0])}
                    tune={{
                      value: r.models[r.members[0]],
                      effort: r.efforts?.[r.members[0]],
                      original: !!r.sessions[r.members[0]],
                      change: (model, effort) => act('model', { member: r.members[0], model, effort }),
                    }}
                    controls={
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
                    }
                  />
                </>
              )}
            </>
          )
        )}
      </main>
      {showRight && (
        <aside>
          <header>
            <h2>{meeting ? '会议详情' : '对话详情'}</h2>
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
                {meeting && r.state !== 'closed' && (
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
                      <small>{m === r.host ? '主持人' : kind(a)}</small>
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
                    <small>
                      <i className={r.state === 'closed' ? 'closed' : r.waiting[m] ? 'paused' : ''} />
                      {r.state === 'closed'
                        ? '已结束'
                        : m === 'me'
                          ? '在线'
                          : r.active === m
                            ? '正在回复'
                            : r.queue.includes(m)
                              ? '待发言'
                              : r.waiting[m]
                                ? labels[r.waiting[m].status]
                                : '空闲'}
                    </small>
                  </div>
                )
              })}
              {r.waiting.claude && (
                <small>等待 Claude Desktop。请在 Claude Desktop 中让它查看这场会议。</small>
              )}
            </section>
            <section>
              <h3>
                关联任务
                <Button icon={Plus} onClick={() => open('task')}>
                  添加任务
                </Button>
              </h3>
              {r.members.some((m) => agent(m).models) && (
                <Coordination key={r.id} {...{ r, agent, run, open, toast, canTeam, runningTeam }} />
              )}
              {!r.tasks.length && !r.plan?.length && <small>暂无关联任务</small>}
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
                  {t.state === 'gate' && <Button onClick={() => open('decide', t)}>处理决策</Button>}
                  {t.state === 'ready' && <Button onClick={() => open('dispatch', t)}>派发到 Orca</Button>}
                  {t.kind === 'relay' && <Button onClick={() => open('thread', t)}>任务讨论</Button>}
                  {(t.dispatchId || t.requestId) && ['blocked', 'dispatched'].includes(t.state) && (
                    <div className="row">
                      <Button icon={RefreshCw} onClick={() => act('report', { taskId: t.id })}>
                        查看进度
                      </Button>
                      {t.dispatchId && ['dispatched', 'blocked'].includes(t.state) && (
                        <Button onClick={() => open('stopWorker', t)}>停止</Button>
                      )}
                    </div>
                  )}
                  {t.state === 'blocked' && <small>请到 Orca 查看权限请求</small>}
                  {t.receipt && (
                    <div className="receipt">
                      <CircleCheck size={14} />
                      {t.receipt === 'worker_done' ? '已收到 Worker 回执' : '项目对话结果已核对'}
                    </div>
                  )}
                  {t.error && <div className="task-error">{t.error}</div>}
                  {t.workspace && (
                    <Button icon={Layers3} onClick={() => act('workerOpen', { taskId: t.id })}>
                      打开工作树
                    </Button>
                  )}
                  {t.result && <Rich body={t.result} />}
                </div>
              ))}
            </section>
            {meeting && (
              <section>
                <h3>
                  <FileText size={18} />
                  会议纪要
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
                          {l.slice(6)}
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
        (modal.type === 'collaborate' && r ? (
          <Collaboration
            {...{ r, data, agent, run }}
            leader={modal.item}
            close={() => show(null)}
            showDetails={() => setRight(true)}
          />
        ) : ['project', 'projectAdd'].includes(modal.type) ? (
          <ProjectDialog item={modal.item} {...{ data, show, run, compose, toast }} />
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
              project: modal.type === 'meeting' ? modal.item?.id || r?.project || project : project,
              select,
              toast,
            }}
          />
        ))}
      {error && (
        <div className="toast" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}
function Coordination({ r, agent, run, open, toast, canTeam, runningTeam }) {
  const leaders = r.members.filter((m) => agent(m).models)
  const [leader, choose] = useState(leaders.includes(r.host) ? r.host : leaders[0])
  const [working, set] = useState('')
  const go = async (mode) => {
    set(mode)
    try {
      await run('coordinate', { mode, leader, id: r.id })
    } catch (err) {
      toast(err.message)
    } finally {
      set('')
    }
  }
  return (
    <div className="coordinate">
      <div className="row">
        <select aria-label="统筹成员" value={leader} onChange={(ev) => choose(ev.target.value)}>
          {leaders.map((m) => (
            <option key={m} value={m}>
              {agent(m).name} 统筹
            </option>
          ))}
        </select>
        <Button disabled={!!working || runningTeam} onClick={() => go('plan')}>
          {working === 'plan' ? '拆分中…' : '拆分任务'}
        </Button>
        {r.tasks.some((t) => t.result) && (
          <Button disabled={!!working} onClick={() => go('digest')}>
            {working === 'digest' ? '汇总中…' : '汇总结果'}
          </Button>
        )}
      </div>
      {canTeam && !runningTeam && (
        <Button
          icon={GitFork}
          className="team-start"
          disabled={!!working}
          onClick={() => open('collaborate', leader)}
        >
          {r.plan?.filter((d) => !r.tasks.some((t) => t.draft === d.id)).length > 1
            ? '确认分工并执行'
            : '协同执行'}
        </Button>
      )}
      {r.collaboration && (
        <div className="batch-progress">
          <div className="row">
            <b>Orca 协作</b>
            <small>{labels[r.collaboration.state]}</small>
          </div>
          <div className="task-lines">
            {r.collaboration.tasks.map((id) => {
              const t = r.tasks.find((t) => t.id === id)
              return <span key={id} className={t?.state} title={t?.title + ' · ' + labels[t?.state]} />
            })}
          </div>
          <small>
            {r.collaboration.error ||
              r.tasks.filter((t) => t.batch === r.batch && t.state === 'completed').length +
                ' / ' +
                r.collaboration.tasks.length +
                ' 项已完成'}
          </small>
        </div>
      )}
      {r.plan
        ?.filter((d) => !r.tasks.some((t) => t.draft === d.id))
        .map((d) => (
          <Button
            key={d.id}
            className="todo"
            icon={Plus}
            title={'确认草案 ' + d.title}
            onClick={() => open('task', d)}
          >
            {d.title} · {agent(d.target).name}
          </Button>
        ))}
      {r.digest && (
        <>
          <b>结果汇总</b>
          <Rich body={r.digest} />
        </>
      )}
    </div>
  )
}
function Timeline({ r, agent, act }) {
  const ref = useRef(),
    [down, set] = useState(false)
  const remember = () => {
    const el = ref.current
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 55
    positions.set(r.id, bottom ? -1 : el.scrollTop)
    set(!bottom)
  }
  useLayoutEffect(() => {
    const el = ref.current
    const last = positions.get(r.id) ?? -1
    el.scrollTop = last < 0 ? el.scrollHeight : last
    remember()
  }, [r.messages.length, r.partial, r.summary, r.active])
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
        {r.messages.map((m) => {
          const mine = m.author === 'me',
            group = r.kind === 'meeting'
          const marked = r.contextPins?.includes(m.seq)
          return (
            <div className={'message ' + (mine ? 'mine' : 'answer') + (group ? ' group' : '')} key={m.seq}>
              {group && !mine && <Avatar id={m.author} />}
              <div className="message-content">
                {group && !mine && (
                  <div className="speaker">
                    <b>{agent(m.author).name}</b>
                    <small>{m.author === r.host ? '主持人' : kind(agent(m.author))}</small>
                  </div>
                )}
                <div className="message-body">
                  <Files room={r.id} files={m.files} />
                  {mine ? <div className="user-text">{m.body}</div> : <Rich body={m.body} />}
                </div>
                <div className={'byline' + (marked ? ' marked' : '')}>
                  <small>{time(m.at)}</small>
                  <Clipboard body={m.body} />
                  {!group && (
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
          )
        })}
        {r.active && (
          <div className="message answer">
            {r.kind === 'meeting' && <Avatar id={r.active} />}
            <div>
              {r.kind === 'meeting' && <b>{agent(r.active).name}</b>}
              {!r.partial && <small className="typing"> 正在回复…</small>}
              <Rich body={r.partial || ''} />
            </div>
          </div>
        )}
        {r.summary && (
          <div className="summary">
            <h3>
              <FileText size={19} /> 会议纪要
            </h3>
            <Rich body={r.summary} />
          </div>
        )}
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
createRoot(document.getElementById('root')).render(<App />)
