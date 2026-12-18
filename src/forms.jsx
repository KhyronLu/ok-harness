import React, { useState } from 'react'
import { Plus, RefreshCw, Monitor, Sun, Moon, ChevronRight, Pencil, Check, Copy } from 'lucide-react'
import { Button, Sheet, Avatar, Model, Project, Clipboard, kind, shown, labels, Rich } from './common'
export function Forms({ modal, show, data, r, run, agent, theme, changeTheme, project, select, toast }) {
  const { type, item } = modal
  const [members, set] = useState(
    type === 'meeting'
      ? data.agents
          .filter((a) => shown(a) && !a.external)
          .slice(0, 2)
          .map((a) => a.id)
      : [],
  )
  const [models, setModels] = useState({}),
    [host, setHost] = useState('me'),
    [proj, setProj] = useState(project)
  const [provider, setProvider] = useState(item?.provider || 'codex'),
    [target, setTarget] = useState(item?.target || 'me')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [token, setToken] = useState('')
  const close = () => show(null)
  const invoke = async (op, args = {}) => {
    setError('')
    setBusy(true)
    try {
      return await run(op, args)
    } catch (err) {
      setError(err.message)
      return null
    } finally {
      setBusy(false)
    }
  }
  const submit = async (ev) => {
    ev.preventDefault()
    const f = Object.fromEntries(new FormData(ev.target))
    let result
    if (type === 'meeting') {
      result = await invoke('create', {
        kind: 'meeting',
        topic: f.topic,
        members,
        models,
        host,
        project: proj,
        auto: !!f.auto,
        limit: Number(f.limit),
      })
    } else if (type === 'invite')
      result = await invoke('invite', { member: members[0], model: models[members[0]] })
    else if (type === 'persona')
      result = await invoke('persona', {
        ...f,
        id: item?.id,
        provider,
        model: models[provider] || (provider === item?.provider ? item.model : agent(provider).model),
      })
    else if (type === 'task') {
      result = await invoke('task', {
        ...f,
        target,
        kind: target === 'me' ? 'note' : agent(target).external ? 'relay' : 'orca',
        confirm: true,
        spec: f.spec || f.title,
        draft: item?.id,
      })
    } else if (type === 'decide')
      result = await invoke('decide', { taskId: item.id, resolution: f.resolution })
    else if (type === 'settings') result = await invoke('limit', { limit: Number(f.limit) })
    else if (type === 'thread') result = await invoke('thread', { taskId: item.id, body: f.body })
    else if (type === 'dispatch' || type === 'stopWorker')
      result = await invoke(type, { taskId: item.id, confirm: true })
    else result = await invoke(type, f)
    if (result !== null) close()
  }
  const titles = {
    meeting: '新会议',
    invite: '邀请成员',
    persona: item ? '编辑本地 Bot' : '新建本地 Bot',
    settings: '设置',
    task: '添加任务',
    close: '结束会议',
    minutes: '编辑纪要',
    rename: '重命名',
    dispatch: '派发到 Orca',
    decide: '处理决策',
    stopWorker: '停止执行',
    thread: '任务讨论',
    inbox: '外部任务',
    project: '项目与工作树',
  }
  const buttons = {
    meeting: '开始会议',
    invite: '邀请',
    persona: '保存',
    settings: '完成',
    task: target === 'me' ? '添加' : agent(target).external ? '发送外部任务' : '创建 Orca 任务',
    close: '结束并生成纪要',
    minutes: '保存',
    dispatch: '确认派发',
    decide: '记录决策',
    stopWorker: '确认停止',
    thread: '发送',
    rename: '保存',
  }
  const options = data.agents.filter((a) => shown(a) && (type !== 'invite' || !r.members.includes(a.id)))
  const local = data.agents.filter((a) => a.models)
  return (
    <Sheet title={titles[type]} close={close}>
      <form onSubmit={submit}>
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
        {['meeting', 'invite'].includes(type) && (
          <>
            <div className="label">参会成员</div>
            <div className="choices">
              {options.map((a) => (
                <div className="row" key={a.id}>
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
                  {members.includes(a.id) ? (
                    <Model
                      agent={a}
                      value={models[a.id]}
                      change={(m) => setModels({ ...models, [a.id]: m })}
                    />
                  ) : (
                    <small>{kind(a)}</small>
                  )}
                </div>
              ))}
              {!options.length && <small>所有可用成员已在会中</small>}
            </div>
            <small>受邀成员可以看到会议历史。只讨论，派发任务需要单独确认。</small>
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
              <input type="checkbox" name="auto" />
              自动连续讨论
            </label>
            <small>默认先讨论一轮。连续讨论会按轮次使用成员各自的额度。</small>
          </>
        )}
        {type === 'persona' && (
          <>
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
              <textarea name="role" required defaultValue={item?.role} />
            </label>
            <label>
              记忆
              <textarea
                name="memory"
                defaultValue={item?.memory}
                placeholder="跨会话保留，随每次发言提供给模型"
              />
            </label>
            <label>
              运行模型
              <div className="row">
                <select value={provider} onChange={(ev) => setProvider(ev.target.value)}>
                  {local.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <Model
                  agent={agent(provider)}
                  value={models[provider] || (provider === item?.provider ? item.model : '')}
                  change={(m) => setModels({ ...models, [provider]: m })}
                />
              </div>
            </label>
            <small>本地角色由 OK Harness 管理。原生 Bot、群组和定时任务在 Orca 管理。</small>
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
                  .filter(
                    (a) =>
                      shown(a) &&
                      ((a.external && r.members.includes(a.id)) || (r.project && a.native && a.models)),
                  )
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.external ? '外部任务' : 'Orca 工作树'}
                    </option>
                  ))}
              </select>
            </label>
            {target !== 'me' && !agent(target).external && (
              <label>
                派发前的决策问题（可选）
                <input name="question" placeholder="例如，是否采用新的存储格式？" />
              </label>
            )}
            {!r.project && <small>创建会议时关联项目后，可派发到 Orca 工作树。</small>}
          </>
        )}
        {type === 'close' && (
          <>
            <p>停止后续发言，用本机成员整理结论、分歧和待办。已经发出的外部通知不能撤回。</p>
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
        {type === 'decide' && (
          <label>
            {item.gate.question}
            <textarea name="resolution" required />
          </label>
        )}
        {type === 'dispatch' && (
          <>
            <b>{item.title}</b>
            <p>{item.spec}</p>
            <p>
              {agent(item.target).name} 将从 {data.projects.find((p) => p.id === r.project)?.branch}{' '}
              创建独立工作树并执行任务。更改保留在分支中，权限由 Orca 控制。
            </p>
          </>
        )}
        {type === 'stopWorker' && <p>停止「{item.title}」的执行进程，保留工作树。</p>}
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
        {type === 'project' &&
          data.projects
            .filter((p) => p.repo === item.repo)
            .map((p) => (
              <Button
                key={p.id}
                onClick={async () => {
                  if (await invoke('open', { id: p.id })) close()
                }}
              >
                {p.name} / {p.branch}
                <ChevronRight />
              </Button>
            ))}
        {type === 'settings' && (
          <>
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
            {data.agents.map((a) => (
              <div className="row" key={a.id}>
                <span>{a.name}</span>
                <small>
                  {a.disabled
                    ? '未接入'
                    : a.native
                      ? 'Orca 已识别'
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
              的已配置网关调用。Claude Desktop 仅预留 MCP 接口，启用后仍需在 Claude Desktop 中手动查看。Grok
              Bot 需要 routine 和 HTTPS MCP。
            </small>
            <Button icon={Plus} onClick={() => show({ type: 'persona' })}>
              新建本地 Bot
            </Button>
            <Button onClick={() => show({ type: 'inbox' })}>外部任务 · {data.externalTasks.length}</Button>
            {!data.online && <Button onClick={() => invoke('launch')}>启动 Orca</Button>}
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
              disabled={busy || (['meeting', 'invite'].includes(type) && !members.length)}
            >
              {busy ? '处理中…' : buttons[type]}
            </button>
          </footer>
        )}
      </form>
    </Sheet>
  )
}
