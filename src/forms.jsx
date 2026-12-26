import React, { useState } from 'react'
import {
  Plus,
  RefreshCw,
  FolderSync,
  Monitor,
  Sun,
  Moon,
  ChevronRight,
  Pencil,
  Copy,
  MessagesSquare,
  LaptopMinimal,
  Check,
  ShieldCheck,
} from 'lucide-react'
import { PhoneSettings } from './phone-settings'
import { Smartphone } from 'lucide-react'
import {
  Button,
  Sheet,
  Avatar,
  Model,
  Project,
  Clipboard,
  kind,
  shown,
  directIds,
  labels,
  Rich,
} from './common'
import { BackupSettings } from './library'
import { SystemSettings } from './system'
import { WindowAccess } from './window-access'
import { Sidecar } from './sidecar.jsx'
import { Transfer } from './transfer.jsx'
import { UpdateSettings } from './status'
import { clearDrafts } from './drafts'
export function Forms({
  modal,
  show,
  data,
  r,
  run,
  agent,
  theme,
  changeTheme,
  mergedMeetings,
  changeMeetingView,
  project,
  select,
  toast,
}) {
  const { type, item } = modal
  React.useEffect(() => {
    if (type !== 'settings') return
    const section = { claude: '.code-connection', grok: '.grok-connection', sidecar: '.sidecar-settings' }[item]
    if (!section) return
    const handle = requestAnimationFrame(() => document.querySelector(section)?.scrollIntoView({ block: 'center' }))
    return () => cancelAnimationFrame(handle)
  }, [type, item])
  const group = type === 'group' || (type === 'invite' && r?.group)
  const available = (a) =>
    shown(a) &&
    (a.id !== 'claude-code' || (data.local && !(type === 'invite' && r?.auto))) &&
    (!group ||
      (directIds.includes(a.id) && !a.persona && (a.models?.length || a.installed)) ||
      (data.local &&
        a.persona &&
        a.role &&
        shown(agent(a.provider)) &&
        agent(a.provider).models?.some((m) => m.id === a.model)))
  const [members, set] = useState(
    type === 'meeting' || type === 'group'
      ? data.agents
          .filter(
            (a) =>
              available(a) &&
              (a.id !== 'claude-code' ||
                item?.target === a.id ||
                (item?.fromRoom && r.members[0] === a.id)) &&
              !a.external &&
              !a.desktop &&
              !a.persona,
          )
          .sort((a, b) => {
            const rank = (x) =>
              !item?.fromRoom ? 0 : x.id === r.members[0] ? -2 : x.id === item.target ? -1 : 0
            return rank(a) - rank(b)
          })
          .slice(0, 2)
          .map((a) => a.id)
      : [],
  )
  const [models, setModels] = useState(item?.fromRoom ? r.models : {}),
    [efforts, setEfforts] = useState(item?.fromRoom ? r.efforts || {} : {}),
    [host, setHost] = useState('me'),
    [proj, setProj] = useState(project)
  const [discuss, setDiscuss] = useState(false)
  const [automatic, setAutomatic] = useState(false)
  const usingCode = members.includes('claude-code')
  const [provider, setProvider] = useState(
      item?.provider ||
        data.agents.find(
          (a) => shown(a) && directIds.includes(a.id) && a.id !== 'claude-code' && a.models?.length,
        )?.id ||
        'codex',
    ),
    [target, setTarget] = useState('me')
  const [code, setCode] = useState(null)
  const [gemini, setGemini] = useState(null)
  const [renew, setRenew] = useState('')
  const [signingIn, setSigningIn] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [token, setToken] = useState(''),
    [botNames, setBotNames] = useState([]),
    [botChoice, chooseBot] = useState('')
  const tune = (id) => (model, effort) => {
    setModels({ ...models, [id]: model })
    setEfforts({ ...efforts, [id]: effort })
  }
  const close = () => show(null)
  const invoke = async (op, args = {}) => {
    setError('')
    setBusy(op)
    try {
      return await run(op, args)
    } catch (err) {
      setError(err.message)
      return null
    } finally {
      setBusy(false)
    }
  }
  React.useEffect(() => {
    if (type === 'settings' && data.loginDeferred && !data.loading) invoke('refresh', { loginOnly: true })
  }, [type, data.loginDeferred, data.loading])
  const submit = async (ev) => {
    ev.preventDefault()
    const f = Object.fromEntries(new FormData(ev.target))
    let result
    if (type === 'meeting' || type === 'group') {
      result = await invoke('create', {
        kind: 'meeting',
        group: !!group,
        ...(item?.fromRoom ? { fromRoom: item.fromRoom, through: item.through } : {}),
        discuss: !!(group && discuss && f.question?.trim()),
        lead: f.lead,
        body: group ? f.question?.trim() : undefined,
        topic: f.topic,
        members,
        models,
        efforts,
        host,
        project: proj,
        auto: !!f.auto,
        limit: Number(f.limit),
      })
    } else if (type === 'invite')
      result = await invoke('invite', {
        member: members[0],
        model: models[members[0]],
        effort: efforts[members[0]],
      })
    else if (type === 'persona')
      result = await invoke('persona', {
        ...f,
        id: item?.id,
        provider,
        effort: efforts[provider] ?? (provider === item?.provider ? item.effort : ''),
        model: models[provider] || (provider === item?.provider ? item.model : agent(provider).model),
      })
    else if (type === 'task') {
      result = await invoke('task', {
        ...f,
        target,
        kind: target === 'me' ? 'note' : 'relay',
        spec: f.spec || f.title,
      })
    }
    else if (type === 'settings') result = await invoke('limit', { limit: Number(f.limit) })
    else if (type === 'thread') result = await invoke('thread', { taskId: item.id, body: f.body })
    else result = await invoke(type, f)
    if (result !== null) close()
  }
  const titles = {
    meeting: '新会议',
    group: '新建群聊',
    invite: '邀请成员',
    persona: item ? '编辑本地 Bot' : '新建本地 Bot',
    settings: '设置',
    phone: '手机连接',
    task: '添加任务',
    close: r?.group ? '结束群聊' : '结束会议',
    minutes: '编辑纪要',
    rename: '重命名',
    thread: '任务讨论',
    inbox: '外部任务',
  }
  const buttons = {
    meeting: '开始会议',
    group: '创建群聊',
    invite: '邀请',
    persona: '保存',
    settings: '完成',
    task: target === 'me' ? '添加' : '发送外部任务',
    close: '结束并生成纪要',
    minutes: '保存',
    thread: '发送',
    rename: '保存',
  }
  const options = data.agents.filter((a) => available(a) && (type !== 'invite' || !r.members.includes(a.id)))
  const local = data.agents.filter((a) => a.id !== 'claude-code' && a.models && shown(a))
  if (type === 'transfer') return <Transfer {...{ item, run, close }} />
  if (type === 'gemini') {
    if (data.geminiState === 'missing')
      return (
        <Sheet title="连接 Gemini" close={close}>
          <div className="switch-dialog">
            <p>未找到 Gemini Mac 客户端。安装并在客户端登录 Google 账号后，重新检测即可。无需安装 CLI。</p>
            {error && <p role="alert">{error}</p>}
            <footer>
              <a href="https://gemini.google/mac" target="_blank" rel="noreferrer">前往 Google 下载</a>
              <Button className="primary" disabled={!!busy} onClick={() => invoke('refresh')}>重新检测</Button>
            </footer>
          </div>
        </Sheet>
      )
    const detect = async () => {
      setGemini(null)
      setGemini(await invoke('gemini', { action: 'inspect' }))
    }
    return (
      <Sheet title="连接 Gemini" close={close}>
        <div className="switch-dialog">
          <p>在 Mac 的 Gemini 中登录 Google 账号，打开一条已有文字问答的对话，滚到末尾，保留一个可见窗口和空白输入框。</p>
          <small>
            通过辅助功能核对标题和最近一轮问答。连接后可在输入框旁切换 Gemini 模型，连接时不导入历史。仅在你发送时提交文字和引用。
          </small>
          {data.macWindowChecks && (
            <Button className="outline" disabled={!!busy} onClick={() => show({ type: 'transfer', item: { client: 'gemini' } })}>
              无需辅助功能 · 手动接续 Gemini
            </Button>
          )}
          {gemini && <div><Avatar id="gemini-mac" /><b className="cut" title={gemini.title}>{gemini.title}</b></div>}
          {gemini?.temporary && <p>这是 Gemini 临时对话。连接后收发的消息会保存在本机 Harness 历史中。</p>}
          {error && <p role="alert">{error}</p>}
          {error.includes('辅助功能') && (
            <Button className="outline" disabled={!!busy} onClick={() => invoke('gemini', { action: 'access' })}>
              打开辅助功能设置
            </Button>
          )}
          <footer>
            <Button disabled={!!busy} onClick={() => invoke('gemini', { action: 'open' })}>打开 Gemini 登录</Button>
            <Button className={gemini ? '' : 'primary'} disabled={!!busy} onClick={detect}>
              {gemini ? '重新检测' : '检测当前对话'}
            </Button>
            {gemini && (
              <Button className="primary" disabled={!!busy}
                onClick={() => invoke('gemini', { action: 'connect', ...gemini })}>
                连接此对话
              </Button>
            )}
          </footer>
        </div>
      </Sheet>
    )
  }
  return (
    <Sheet title={titles[type]} close={close}>
      <form
        className={group ? 'group-form' : type === 'persona' ? 'persona-form' : undefined}
        onSubmit={submit}
      >
        {type === 'group' && (
          <>
            <div className="form-intro">
              <MessagesSquare size={20} />
              <div>
                <b>同题独立回答，再一起讨论</b>
                <small>每人先看同一份记录。下一条可以 @ 点名，或让大家互评。</small>
              </div>
            </div>
            {item?.fromRoom && (
              <small className="context-note">
                群聊将带入「{r.topic}」截至当前的可用历史（含文本附件）。之后两边独立，原对话保持不变。
              </small>
            )}
            <div className="row group-topic">
              <label>
                群聊名称
                <input
                  autoFocus
                  name="topic"
                  defaultValue={item?.fromRoom ? ('讨论 · ' + r.topic).slice(0, 200) : ''}
                  placeholder="默认使用成员名称"
                  maxLength={200}
                />
              </label>
              <label>
                关联项目
                {item?.fromRoom ? (
                  <span className="cut">{data.projects.find((p) => p.id === proj)?.name || '未关联'}</span>
                ) : (
                  <Project data={data} value={proj} change={setProj} />
                )}
              </label>
            </div>
          </>
        )}
        {type === 'meeting' && (
          <>
            <label>
              会议议题
              <input autoFocus name="topic" placeholder="这次要讨论什么？" required maxLength={200} />
            </label>
            <label>
              关联项目
              <Project data={data} value={proj} change={setProj} />
            </label>
          </>
        )}
        {['meeting', 'invite', 'group'].includes(type) && (
          <>
            <div className="label">
              {group ? (
                type === 'invite' ? (
                  '添加成员'
                ) : (
                  <>
                    直连成员 <small>已选 {members.length} · 选择 2 至 4 位</small>
                  </>
                )
              ) : (
                '参会成员'
              )}
            </div>
            <div className="choices">
              {options.map((a) => (
                <div className={'row' + (members.includes(a.id) ? ' chosen' : '')} key={a.id}>
                  <label className="check">
                    <input
                      type={type === 'invite' ? 'radio' : 'checkbox'}
                      name="member"
                      checked={members.includes(a.id)}
                      onChange={(ev) => {
                        set(
                          ev.target.checked
                            ? type === 'invite'
                              ? [a.id]
                              : [...members, a.id]
                            : members.filter((m) => m !== a.id),
                        )
                        if (host === a.id) setHost('me')
                      }}
                    />
                    <Avatar id={a.id} />
                    {a.name}
                  </label>
                  {a.persona ? (
                    <small title={a.model}>本地 Bot · {agent(a.provider).name}</small>
                  ) : members.includes(a.id) ? (
                    <Model agent={a} value={models[a.id]} effort={efforts[a.id]} change={tune(a.id)} />
                  ) : (
                    <small>{kind(a)}</small>
                  )}
                </div>
              ))}
              {!options.length && <small>暂无可添加的成员</small>}
            </div>
            {group ? (
              <>
                {type === 'group' && (
                  <label>
                    第一个问题 <small>选填</small>
                    <textarea name="question" maxLength={24000} placeholder="留空只建群，不会调用模型。" />
                  </label>
                )}
                {type === 'group' && (
                  <div className="discuss-plan">
                    <label className="discuss-option">
                      <input
                        type="checkbox"
                        name="discuss"
                        checked={discuss}
                        onChange={(e) => setDiscuss(e.target.checked)}
                      />
                      <span>
                        讨论出方案
                        <small>
                          针对首个问题，先各答，再互评，最后汇总分工。
                          {members.length >= 2
                            ? '最多调用 ' + (members.length * 2 + 1) + ' 次。'
                            : '请选至少两位。'}
                        </small>
                      </span>
                    </label>
                    {discuss && members.length > 0 && (
                      <select name="lead" aria-label="首轮汇总人">
                        {members.map((id) => (
                          <option key={id} value={id}>
                            {agent(id).name} 汇总
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
                <small className="local-info">
                  <ShieldCheck size={16} />
                  {members.some((id) => agent(id).persona)
                    ? '本地 Bot 的职责和记忆只加入它自己的请求。它的回复对其他成员可见。'
                    : '群聊成员会收到讨论上下文，关联项目后可只读查看项目文件。'}
                </small>
              </>
            ) : (
              <small>受邀成员可以看到会议历史。需要执行项目任务时，请使用群聊里的「让团队开工」。</small>
            )}
            {members.some((m) => agent(m).desktop) && (
              <small>参会时会将最近会议内容发到已选的 Grok Bot，发送期间会显示它的窗口。</small>
            )}
          </>
        )}
        {type === 'meeting' && (
          <>
            <div className="row">
              <label>
                主持人
                <select value={host} onChange={(ev) => setHost(ev.target.value)}>
                  <option value="me">你</option>
                  {members
                    .filter((m) => !agent(m).external)
                    .map((m) => (
                      <option value={m} key={m}>
                        {agent(m).name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                轮次上限
                <input name="limit" type="number" min="1" max="20" defaultValue={data.limit} />
              </label>
            </div>
            <label className="check">
              <input
                type="checkbox"
                name="auto"
                disabled={usingCode}
                checked={!usingCode && automatic}
                onChange={(e) => setAutomatic(e.target.checked)}
              />
              自动连续讨论
            </label>
            <small>
              {usingCode
                ? 'Claude Code 会在开始会议时发言一次，之后由你手动推进。'
                : '默认先讨论一轮。连续讨论会按轮次使用成员各自的额度。'}
            </small>
          </>
        )}
        {type === 'persona' && (
          <>
            <div className="form-intro">
              <Avatar id="local" />
              <div>
                <b>给常用的 Agent 设定角色</b>
                <small>保存后可以直接对话，也能加入会议。</small>
              </div>
            </div>
            <label>
              名字
              <input
                required
                name="name"
                defaultValue={item?.name}
                maxLength={28}
                placeholder="如 架构评审"
              />
            </label>
            <label>
              职责
              <textarea
                name="role"
                required
                maxLength={1200}
                placeholder="例如，检查方案中的兼容性风险，给出可验证的建议。"
                defaultValue={item?.role}
              />
            </label>
            <label>
              <span>
                记忆 <small>选填</small>
              </span>
              <textarea
                maxLength={3000}
                name="memory"
                defaultValue={item?.memory}
                placeholder="跨会话保留的背景、偏好或约定。请勿填写密钥。"
              />
            </label>
            <div className="persona-runtime">
              <div className="label">运行设置</div>
              <div className="provider-tabs" role="group" aria-label="运行成员">
                {local.map((a) => (
                  <Button key={a.id} aria-pressed={provider === a.id} onClick={() => setProvider(a.id)}>
                    <Avatar id={a.id} />
                    {a.name}
                    {provider === a.id && <Check size={14} />}
                  </Button>
                ))}
              </div>
              {agent(provider).models?.length ? (
                <div className="runtime-fields">
                  <small>模型</small>
                  <small>推理强度</small>
                  <Model
                    agent={agent(provider)}
                    value={models[provider] || (provider === item?.provider ? item.model : '')}
                    effort={efforts[provider] ?? (provider === item?.provider ? item.effort : '')}
                    change={tune(provider)}
                  />
                </div>
              ) : (
                <small>暂未发现模型，请检查登录并刷新成员。</small>
              )}
            </div>
            <small className="local-info">
              <LaptopMinimal size={16} />
              角色保存在本机，可用于单聊、群聊和会议。发言时会向所选模型提供职责和记忆。
            </small>
          </>
        )}
        {type === 'task' && (
          <>
            <label>
              任务名称
              <input name="title" defaultValue={item?.title} required maxLength={200} />
            </label>
            <label>
              说明
              <textarea
                name="spec"
                defaultValue={item?.spec}
                placeholder="只提交这里的任务内容，不附带会议历史"
              />
            </label>
            <label>
              负责人
              <select value={target} onChange={(ev) => setTarget(ev.target.value)}>
                <option value="me">你 · 仅记录</option>
                {data.agents
                  .filter((a) => shown(a) && a.external && r.members.includes(a.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · 外部任务
                    </option>
                  ))}
              </select>
            </label>
          </>
        )}
        {type === 'close' && (
          <>
            {r.work?.tree && <p role="alert">还有未处理的独立工作树，请先应用到项目或丢弃。</p>}
            <p>
              {r.group
                ? '结束后不能继续发言。可由第一位成员整理结论、分歧和待办，也可以自己填写纪要。'
                : '停止后续发言，用本机成员整理结论、分歧和待办。已经发出的外部通知不能撤回。'}
            </p>
            <label>
              或自行填写纪要
              <textarea name="summary" placeholder="留空自动生成" />
            </label>
          </>
        )}
        {type === 'minutes' && (
          <label>
            会议纪要
            <textarea rows={11} name="summary" required defaultValue={r.summary} />
          </label>
        )}
        {type === 'rename' && (
          <label>
            名称
            <input name="topic" required defaultValue={r.topic} maxLength={200} />
          </label>
        )}
        {type === 'inbox' && (
          <>
            {!data.externalTasks.length && <small>暂无独立外部任务</small>}
            {data.externalTasks.map((t) => (
              <Button key={t.id} onClick={() => show({ type: 'thread', item: t })}>
                {t.title} · {labels[t.state]} <ChevronRight />
              </Button>
            ))}
          </>
        )}
        {type === 'thread' && (
          <>
            <b>{item.title}</b>
            <p>{item.spec}</p>
            {item.result && <Rich body={item.result} />}
            {item.thread.map((m) => (
              <p key={m.seq}>
                {m.author} · {m.body}
              </p>
            ))}
            <textarea name="body" required placeholder="向任务参与者发送消息" />
          </>
        )}
        {type === 'phone' && data.local && !data.windows && <PhoneSettings key={r?.id} id={r?.id} />}
        {type === 'settings' && (
          <>
            {data.local && (
              <div className="desktop-connection oauth-settings">
                <div className="row">
                  <ShieldCheck size={18} />
                  <b>OAuth 登录</b>
                  <Button icon={RefreshCw} disabled={!!busy || data.loading} onClick={() => invoke('refresh', { checkLogin: true })}>
                    检查登录
                  </Button>
                </div>
                <small>已登录的账号会自动识别。授权由官方客户端完成，Harness 不保存令牌。</small>
                {!data.loginState && <small>{data.loading || busy === 'refresh' ? '正在检测本机账号…' : '未获取到登录状态，请检查登录。'}</small>}
                {Object.entries(data.loginState || {}).map(([id, status]) => {
                  const name = id === 'codex' ? 'Codex CLI' : 'Antigravity CLI'
                  const connected = status === 'connected'
                  const login = async () => {
                    setRenew('')
                    setSigningIn(id)
                    await invoke('officialLogin', { provider: id, reauthorize: connected })
                    setSigningIn('')
                  }
                  return (
                    <React.Fragment key={id}>
                      <div className="row">
                        <span>{name}</span>
                        <small>{signingIn === id ? '请在浏览器完成授权…' :
                          { connected: '已登录', missing: '未安装', unconfirmed: '未确认登录', unknown: '检测失败' }[status]}</small>
                        {status === 'missing' ? (
                          <a target="_blank" rel="noreferrer" href={id === 'codex'
                            ? 'https://developers.openai.com/codex/cli/'
                            : 'https://antigravity.google/docs/install/?tab=cli'}>安装说明</a>
                        ) : (
                          <Button disabled={!!busy} className={connected ? '' : 'primary'}
                            onClick={() => connected ? setRenew(renew === id ? '' : id) : login()}>
                            {connected ? '重新授权' : id === 'codex' ? '使用 ChatGPT 登录' : '使用 Google 登录'}
                          </Button>
                        )}
                      </div>
                      {renew === id && connected && (
                        <div className="oauth-confirm">
                          <small>将启动 {name} 官方登录。授权可能更换这台电脑上该 CLI 使用的账号，影响后续请求和额度。Harness 不会先退出当前账号。</small>
                          <div className="row">
                            <Button disabled={!!busy} onClick={() => setRenew('')}>取消授权操作</Button>
                            <Button disabled={!!busy} className="primary" onClick={login}>继续官方登录</Button>
                          </div>
                        </div>
                      )}
                    </React.Fragment>
                  )
                })}
                {signingIn && <small>如果没有弹出浏览器，请检查官方客户端。登录后可以再次检查状态。</small>}
                {data.gemini && (
                  <div className="row">
                    <span>Gemini · 原窗口</span>
                    <small>{{ running: '运行中', closed: '已安装', missing: '未安装' }[data.geminiState] || '待检测'}</small>
                    <Button disabled={!!busy} onClick={() => show({ type: 'gemini' })}>
                      {data.geminiState === 'missing' ? '安装说明' : '连接对话'}
                    </Button>
                  </div>
                )}
              </div>
            )}
            {data.canCheckPermissions && <WindowAccess openSettings={() => invoke('windowAccess')} />}
            {data.macWindowChecks && <Sidecar run={run} />}
            <label>
              外观
              <div className="row">
                {[
                  ['light', '浅色', Sun],
                  ['dark', '深色', Moon],
                  ['auto', '系统', Monitor],
                ].map(([v, t, I]) => (
                  <Button
                    className={theme === v ? 'selected' : ''}
                    key={v}
                    icon={I}
                    onClick={() => changeTheme(v)}
                  >
                    {t}
                  </Button>
                ))}
              </div>
            </label>
            {data.local && (
              <div className="desktop-connection">
                <Button icon={FolderSync} className="settings-import" disabled={!!busy}
                  onClick={() => show({ type: 'projectSync', fromSettings: true })}>
                  导入项目和会话
                  <ChevronRight size={16} />
                </Button>
                <small>从本机客户端查找项目和历史。先预览再选择，随时可回来同步新记录。</small>
              </div>
            )}
            {data.local && !data.windows && (
              <Button icon={Smartphone} onClick={() => show({ type: 'phone' })}>
                手机连接
              </Button>
            )}
            {data.local && <SystemSettings />}
            {data.local && <UpdateSettings />}
            {data.local && <BackupSettings />}
            <label>
              选中消息时
              <select
                defaultValue={localStorage.selectionStyle || 'menu'}
                onChange={(ev) => (localStorage.selectionStyle = ev.target.value)}
              >
                <option value="menu">显示菜单 · 添加评论或在侧边提问</option>
                <option value="reply">快捷回复 · 直接输入回复</option>
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={!!mergedMeetings}
                onChange={(ev) => changeMeetingView?.(ev.target.checked)}
              />
              <b>把会议显示在群聊中</b>
              <small>
                只合并侧栏和项目会话的显示，旧会议数据、主持人、轮次和控制方式保持不变。关闭后恢复独立的会议入口。
              </small>
            </label>
            <label>
              默认会议轮次上限
              <input type="number" min="1" max="20" name="limit" defaultValue={data.limit} />
            </label>
            <div className="row">
              <b>成员与连接</b>
              <small>{data.relayOnline ? '中转已启动' : '中转未启动'}</small>
              <Button icon={RefreshCw} disabled={busy} onClick={() => invoke('refresh')}>
                刷新
              </Button>
            </div>
            {data.local && (
              <div className="client-connection">
                <b>{data.windows ? 'Codex 和 Antigravity 原窗口' : 'Codex 和 Antigravity 桌面客户端'}</b>
                <small>打开并登录桌面客户端后点「刷新」。{!data.windows && 'Codex 通过本地服务连接。'}使用原窗口时，保持目标对话可见、输入框空白，选好模型和推理强度后可先点「应用到原窗口」。无法核对时会停止，不会改用 CLI 发送。</small>
              </div>
            )}
            {data.local && (
              <div className="desktop-connection code-connection">
                <div className="row">
                  <b>Claude Code</b>
                  <small>{data.codeEnabled ? '已启用' : '未启用'}</small>
                  <Button
                    icon={RefreshCw}
                    disabled={!!busy}
                    onClick={async () => setCode(await invoke('claudeCode', { action: 'inspect' }))}
                  >
                    {busy === 'claudeCode' ? '检测中…' : '检测登录'}
                  </Button>
                </div>
                <small>
                  使用 Anthropic 签名的本机
                  CLI。项目单聊限只读，群聊、手动会议和侧边聊天禁用工具。只在选中后发送，使用本人账户的额度。
                </small>
                {code?.state === 'signed-out' && (
                  <div className="row">
                    <small>未登录。在终端运行登录命令，授权后重新检测。</small>
                    <Clipboard body={code.login} />
                  </div>
                )}
                {code?.state === 'missing' && (
                  <small>未找到已签名的 {data.windows ? 'Windows' : 'macOS'} 版 Claude Code。请安装官方 CLI。</small>
                )}
                {code?.state === 'upgrade' && (
                  <small>需要支持受限模式的新版 Claude Code，请升级后再试。</small>
                )}
                {code?.state === 'unavailable' && (
                  <small>无法确认登录状态。请在终端检查 Claude Code 后重试。</small>
                )}
                {code?.state === 'ready' && (
                  <small>
                    本人登录 · {code.label}。请确认符合 Anthropic 的使用条款、支持地区和组织要求。API
                    用量可能单独计费。
                  </small>
                )}
                {data.codeEnabled ? (
                  <Button
                    className="outline"
                    disabled={!!busy}
                    onClick={async () => setCode(await invoke('claudeCode', { action: 'off' }))}
                  >
                    停用 Claude Code
                  </Button>
                ) : (
                  code?.state === 'ready' && (
                    <Button
                      className="outline"
                      disabled={!!busy}
                      onClick={async () =>
                        setCode(await invoke('claudeCode', { action: 'on', method: code.method }))
                      }
                    >
                      启用 Claude Code
                    </Button>
                  )
                )}
              </div>
            )}
            {data.desktop && (
              <div className="desktop-connection grok-connection">
                <div className="row">
                  <b>Grok Bot · 原窗口</b>
                  <Button disabled={busy} icon={RefreshCw} onClick={() => invoke('desktop')}>
                    重新检测
                  </Button>
                </div>
                {data.macWindowChecks && (
                  <Button className="outline" disabled={!!busy} onClick={() => show({ type: 'transfer', item: { client: 'grok' } })}>
                    无需辅助功能 · 预填 Grok Bot 草稿
                  </Button>
                )}
                {data.desktop.bot &&
                  (botNames.length ? (
                    <div className="row">
                      <select
                        aria-label="选择 Grok Bot"
                        value={botChoice || data.desktop.bot}
                        onChange={(e) => chooseBot(e.target.value)}
                      >
                        {botNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <Button
                        className="outline"
                        disabled={busy || !botChoice || botChoice === data.desktop.bot}
                        onClick={async () => {
                          if (await invoke('desktop', { target: botChoice })) {
                            setBotNames([])
                            chooseBot('')
                          }
                        }}
                      >
                        切换 Bot
                      </Button>
                    </div>
                  ) : (
                    <div className="row">
                      <span className="cut">当前 Bot · {data.desktop.bot}</span>
                      <Button
                        disabled={busy}
                        onClick={async () => {
                          const list = await invoke('desktop', { list: true })
                          setBotNames([...new Set(list?.names || [])])
                          chooseBot('')
                        }}
                      >
                        选择 Bot
                      </Button>
                    </div>
                  ))}
                {data.desktop.previous && <small>上次连接 · {data.desktop.previous}</small>}
                <small>{data.desktop.message}</small>
                {data.desktop.code === 'preview' && (
                  <Button
                    className="outline"
                    disabled={busy}
                    onClick={() => invoke('desktop', { back: true })}
                  >
                    返回聊天并重连
                  </Button>
                )}
                {data.desktop.code === 'access' && (
                  <Button
                    className="outline"
                    disabled={busy}
                    onClick={() => invoke('desktop', { open: 'access' })}
                  >
                    打开辅助功能设置
                  </Button>
                )}
                {['closed', 'window'].includes(data.desktop.code) && (
                  <Button
                    className="outline"
                    disabled={busy}
                    onClick={() => invoke('desktop', { open: 'bot' })}
                  >
                    打开 Grok Bot
                  </Button>
                )}
                <small>
                  切换会打开对应的 Grok Bot 对话。只在你将它选为成员时发送。当前输入框有草稿时会暂停。
                </small>
              </div>
            )}
            {data.agents
              .filter((a) => !a.desktop && a.id !== 'claude-code')
              .map((a) => (
                <div className="row" key={a.id}>
                  <span>
                    {a.name}
                    {a.id === 'grok' ? ' · MCP' : ''}
                  </span>
                  <small>
                    {a.client ? (a.shared
                      ? data.checking ? '本地服务 · 检测中' : a.observed ? '本地服务 · 未获取模型' : '本地服务 · 已获取模型'
                      : '桌面客户端 · 原窗口') : a.disabled
                      ? a.installed === false
                        ? '未找到 CLI'
                        : '未接入'
                        : a.persona
                          ? '本地 Bot'
                          : a.external
                            ? 'MCP 已启用'
                            : '本机 CLI'}
                  </small>
                  {a.persona && (
                    <Button title="编辑" icon={Pencil} onClick={() => show({ type: 'persona', item: a })} />
                  )}
                </div>
              ))}
            <small>
              列表反映模型发现情况，实际可用性取决于登录和额度。WorkBuddy 通过 DeepSeek Harness
              的已配置网关调用。Claude Desktop 历史、手动 MCP 和 Claude Code 直连相互独立。Grok Bot
              的可选云端通道需要 routine 和 HTTPS MCP。
            </small>
            <Button icon={Plus} onClick={() => show({ type: 'persona' })}>
              新建本地 Bot
            </Button>
            <Button onClick={() => show({ type: 'inbox' })}>外部任务 · {data.externalTasks.length}</Button>
            <b>配对另一窗口</b>
            <small>仅把配对码交给自己的设备，配对后可以操作本机项目。5 分钟内有效一次。</small>
            {token ? (
              <div className="row">
                <input readOnly value={token} />
                <Clipboard body={token} />
              </div>
            ) : (
              <Button icon={Copy} onClick={async () => setToken((await invoke('ticket'))?.token)}>
                生成配对码
              </Button>
            )}
            <Button
              onClick={async () => {
                await invoke('logout')
                clearDrafts()
                location.reload()
              }}
            >
              退出此窗口的登录
            </Button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {buttons[type] && (
          <footer>
            <Button onClick={close}>取消</Button>
            <button
              className="primary"
              disabled={
                busy ||
                (['meeting', 'invite'].includes(type) && !members.length) ||
                (type === 'group' && members.length < 2) ||
                (type === 'persona' && !agent(provider).models?.length)
              }
            >
              {busy ? '处理中…' : buttons[type]}
            </button>
          </footer>
        )}
      </form>
    </Sheet>
  )
}
