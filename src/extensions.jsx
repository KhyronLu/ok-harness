import React, { useState, useEffect } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  CodeXml,
  FileSearch,
  GitFork,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Pin,
  PinOff,
  Bell,
  LayoutGrid,
} from 'lucide-react'
import { api, Button, Sheet } from './common'
import './extensions.css'

const pins = [
  { id: 'usage', title: 'PowerTools', icon: SlidersHorizontal },
  { id: 'basic', title: 'Basic Memory', icon: BookOpen },
]
const readPins = () => {
  try {
    const value = JSON.parse(localStorage.extensionPins)
    if (Array.isArray(value)) return value
  } catch {}
  return ['usage']
}
export function usePins() {
  const [ids, set] = useState(readPins)
  const toggle = (id) => {
    const next = ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id]
    localStorage.extensionPins = JSON.stringify(next)
    set(next)
  }
  return { ids, toggle }
}
export function ExtensionLinks({ open, pinned, data }) {
  if (!data.local) return null
  return (
    <>
      <Button icon={Clock3} onClick={() => open('routines')} aria-label="自动化">
        自动化{data.reminders > 0 && <span className="ext-unread">{data.reminders}</span>}
      </Button>
      <Button icon={LayoutGrid} onClick={() => open('plugins')}>
        插件
      </Button>
      {pins
        .filter((p) => pinned.ids.includes(p.id))
        .map((p) => (
          <Button
            icon={p.icon}
            key={p.id}
            className="ext-pinned"
            onClick={() => open(p.id)}
            title={p.id === 'usage' ? 'PowerTools · 用量中心' : p.title}
          >
            {p.title}
          </Button>
        ))}
    </>
  )
}
export function Plugins({ data, open, pinned, close }) {
  const [info, set] = useState(null)
  const [refresh, update] = useState(0)
  useEffect(() => {
    let current = true
    set(null)
    api('plugins')
      .then((v) => {
        if (current) set(v)
      })
      .catch(() => {
        if (current) set({ error: true })
      })
    return () => {
      current = false
    }
  }, [refresh])
  const label = (k, a, b) => (!info ? '检测中…' : info.error ? '检测失败' : info[k] ? a : b)
  const rows = [
    {
      ...pins[0],
      status: label('power', '已找到原生记录', '内置统计'),
      about: '查看请求、缓存、额度和费用。可读取 Antigravity PowerTools 的本机记录。',
      ready: true,
    },
    {
      ...pins[1],
      status: label('basic', '已检测到本机项目', '未配置'),
      about: '查找本机笔记，选取片段加入当前草稿。保存回复时可确认追加或新建。',
      ready: info?.basic,
    },
    {
      id: 'claude',
      title: 'Claude Code',
      icon: CodeXml,
      status: data.codeEnabled ? '已启用' : '未启用',
      about: '用本机官方 CLI 单聊、互评和汇总，以本人的登录方式计费。',
      ready: data.codeEnabled,
    },
    {
      id: 'orca',
      title: 'Orca',
      icon: GitFork,
      status:
        data.orcaInstalled === false
          ? '可选 · 未安装'
          : data.orcaDisabled
            ? '已停用'
            : data.online
              ? '已连接'
              : '未连接',
      about: '连接原生项目会话、Bot 与工作树，派发任务需要单独确认。',
      ready: data.online && !data.orcaDisabled,
    },
  ]
  return (
    <Sheet title="插件" close={close}>
      <section className="ext-panel">
        <div className="ext-intro">
          <b>内置集成</b>
          <Button
            icon={RefreshCw}
            title="重新检测插件"
            onClick={() => update(refresh + 1)}
            disabled={!info}
          />
        </div>
        {rows.map(({ id, title, icon: Icon, status, about, ready }) => {
          const pin = pinned.ids.includes(id),
            canPin = pins.some((p) => p.id === id)
          return (
            <div key={id} className="ext-row">
              <span className={'ext-icon ' + id}>
                <Icon size={21} />
              </span>
              <div className="ext-info">
                <div>
                  <strong>{title}</strong>
                  <small className={ready ? 'ready' : ''}>{status}</small>
                </div>
                <p>{about}</p>
              </div>
              <div className="ext-options">
                {canPin && (
                  <Button
                    title={(pin ? '从侧栏移除 ' : '固定到侧栏 ') + title}
                    icon={pin ? PinOff : Pin}
                    aria-pressed={pin}
                    onClick={() => pinned.toggle(id)}
                  />
                )}
                <Button
                  className="outline"
                  title={(canPin ? '打开 ' : '管理 ') + title}
                  onClick={() => open(canPin ? id : 'settings', id)}
                >
                  {canPin ? '打开' : '管理'}
                </Button>
              </div>
            </div>
          )
        })}
        <small>只使用内置适配器。固定到侧栏仅影响这个窗口所在的客户端。</small>
      </section>
    </Sheet>
  )
}

const types = {
  usage: {
    icon: Activity,
    name: '用量日报',
    title: '汇总过去 24 小时的用量',
    hint: '统计输入、输出、缓存与异常，不调用模型。',
  },
  reminder: { icon: Bell, name: '提醒', title: '提醒我跟进一件事', hint: '到时在自动化入口显示未读提醒。' },
  review: {
    icon: FileSearch,
    name: '项目检查',
    title: '检查项目中的待办事项',
    hint: 'Codex 在本机只读检查，每次新开一条项目对话。',
  },
}
const sources = { harness: 'OK Harness', power: 'Antigravity · PowerTools', claude: 'Claude · 本机历史' }
const repeats = { daily: '每天', weekdays: '工作日', weekly: '每周' }
const days = '日一二三四五六'
const states = {
  started: '准备中',
  completed: '已完成',
  failed: '未完成，请检查配置',
  missed: '已错过，未补跑',
  interrupted: '已中断',
  paused: '已暂停',
  running: '检查中',
  busy: '上轮或项目忙，已跳过',
  stopped: '已停止',
  unavailable: '原对话已移除',
}
const stamp = (n) =>
  new Date(n).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const schedule = (r) => (r.repeat === 'weekly' ? '每周' + days[r.weekday] : repeats[r.repeat]) + ' ' + r.time
function RoutineEditor({ start, projects, models, save, back, pending }) {
  const [value, put] = useState(start)
  const change = (k, v) => put({ ...value, [k]: v })
  const field = (k) => ({ value: value[k] ?? '', onChange: (e) => change(k, e.target.value) })
  const review = value.type === 'review',
    usage = value.type === 'usage'
  const invalid =
    review && (!projects.some((p) => p.id === value.project) || !models.some((m) => m.id === value.model))
  return (
    <form
      className="ext-form"
      onSubmit={(ev) => {
        ev.preventDefault()
        save(value)
      }}
    >
      <Button icon={ArrowLeft} onClick={back} disabled={pending}>
        {types[value.type].name}
      </Button>
      <label>
        任务名称
        <input autoFocus required maxLength={80} {...field('name')} />
      </label>
      {usage ? (
        <label>
          用量来源
          <select {...field('source')}>
            {Object.entries(sources).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          {review && (
            <div className="ext-fields">
              <label>
                本机项目
                <select {...field('project')} required>
                  <option value="">选择项目</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Codex 模型
                <select {...field('model')} required>
                  <option value="">选择模型</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label || m.id}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <label>
            {review ? '检查要求' : '提醒内容'}
            <textarea
              rows={4}
              required
              maxLength={review ? 4000 : 800}
              placeholder={
                review ? '例如，核对新增测试是否覆盖本周的修复，列出涉及文件。' : '例如，查看本周的缓存异常。'
              }
              {...field('body')}
            />
          </label>
        </>
      )}
      <div className="ext-fields">
        <label>
          重复
          <select {...field('repeat')}>
            {Object.entries(repeats).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        {value.repeat === 'weekly' && (
          <label>
            星期
            <select value={value.weekday} onChange={(ev) => change('weekday', Number(ev.target.value))}>
              {[1, 2, 3, 4, 5, 6, 0].map((n) => (
                <option value={n} key={n}>
                  周{days[n]}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          本机时间
          <input type="time" required {...field('time')} />
        </label>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={value.enabled}
          onChange={(e) => change('enabled', e.target.checked)}
        />
        保存后启用
      </label>
      <small>
        {invalid
          ? '需要可用的 Codex 模型与本机项目。'
          : review
            ? '只读权限，保存并启用后会按时发送检查要求及相关项目上下文，消耗本人额度。关闭或暂停可以阻止后续运行。'
            : types[value.type].hint}
      </small>
      <div className="ext-end">
        <Button onClick={back} disabled={pending}>
          取消
        </Button>
        <button type="submit" className="primary" disabled={invalid || pending}>
          {value.enabled ? '保存并启用' : '保存为暂停'}
        </button>
      </div>
    </form>
  )
}
function Result({ entry, go }) {
  return (
    <div className="ext-result">
      <div>
        <small>
          {stamp(entry.at)} · {entry.manual ? '手动' : '定时'} · {states[entry.state]}
        </small>
        {entry.room && (
          <Button icon={ArrowUpRight} onClick={() => go(entry.room)}>
            查看对话
          </Button>
        )}
      </div>
      {entry.message && <p>{entry.message}</p>}
      {entry.tokens != null && (
        <p>
          {sources[entry.source]} · {entry.count} 条记录 · {entry.estimated ? '约 ' : ''}
          {entry.tokens.toLocaleString()} tok ·{' '}
          {entry.cacheable
            ? '缓存命中 ' + ((100 * entry.cached) / entry.cacheable).toFixed(1) + '%'
            : '无缓存数据'}{' '}
          · {entry.zero} 条零读取，{entry.alerts} 条异常
        </p>
      )}
    </div>
  )
}
export function Routines({ close, data, project, select }) {
  const [content, put] = useState(null),
    [draft, edit] = useState(null),
    [picked, view] = useState(null)
  const [pending, wait] = useState(false),
    [error, issue] = useState(''),
    [confirm, ask] = useState(null)
  const projects = data.projects.filter((p) => p.path)
  const models = data.agents.find((a) => a.id === 'codex' && !a.disabled)?.models || []
  const load = async (action = 'list', r, values = {}) => {
    if (pending) return
    wait(true)
    issue('')
    try {
      const result = await api('routines', { ...values, action, item: r?.id, rev: r?.rev })
      put(result)
      if (action === 'remove') view(null)
      if (action === 'run') view(r.id)
      edit(null)
      ask(null)
    } catch (e) {
      issue(e.message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    load()
  }, [])
  const create = (type) => {
    issue('')
    edit({
      type,
      name: types[type].title,
      body: '',
      source: 'harness',
      project: project || '',
      model: models[0]?.id || '',
      repeat: 'daily',
      weekday: 1,
      time: '09:00',
      enabled: false,
    })
  }
  const item = content?.items.find((r) => r.id === picked)
  const back = () => {
    issue('')
    ask(null)
    edit(null)
    view(null)
  }
  const propose = (action, r, values = {}) => {
    if (action === 'remove' || (r.type === 'review' && (action === 'run' || values.enabled)))
      ask({ action, r, values })
    else load(action, r, values)
  }
  return (
    <Sheet title={draft ? (draft.id ? '编辑自动化' : '新建自动化') : '自动化'} close={close}>
      <div inert={!!confirm} className="ext-stage">
        {draft ? (
          <RoutineEditor
            {...{ start: draft, projects, models, back, pending }}
            save={(v) => propose('save', v, v)}
          />
        ) : (
          <section className="ext-panel">
            <div className="ext-intro">
              {item ? (
                <Button icon={ArrowLeft} onClick={back}>
                  全部任务
                </Button>
              ) : (
                <b>新建自动化</b>
              )}
              <Button title="刷新任务" icon={RefreshCw} disabled={pending} onClick={() => load()} />
            </div>
            {!item && (
              <div className="ext-types">
                {Object.entries(types).map(([type, { name, icon: Icon, hint }]) => (
                  <Button
                    key={type}
                    disabled={!content || pending}
                    title={'新建' + name}
                    onClick={() => create(type)}
                  >
                    <span>
                      <Icon size={19} />
                      <Plus size={16} />
                    </span>
                    <strong>{name}</strong>
                    <small>{hint}</small>
                  </Button>
                ))}
              </div>
            )}
            {item ? (
              <>
                <div className="ext-current">
                  <strong>{item.name}</strong>
                  <small>
                    {schedule(item)} · {item.enabled ? '下次 ' + stamp(item.next) : '已暂停'} ·{' '}
                    {types[item.type].name}
                  </small>
                  {item.type === 'review' && (
                    <small>
                      {projects.find((p) => p.id === item.project)?.name || '原项目已离线'} · {item.model} ·
                      只读
                    </small>
                  )}
                  <p>{item.body || sources[item.source]}</p>
                  <div className="ext-controls">
                    <Button
                      className="outline"
                      disabled={pending}
                      onClick={() => propose('run', item)}
                      icon={Play}
                    >
                      立即运行
                    </Button>
                    <Button
                      icon={item.enabled ? Pause : Clock3}
                      disabled={pending}
                      onClick={() => propose('toggle', item, { enabled: !item.enabled })}
                    >
                      {item.enabled ? '暂停' : '启用'}
                    </Button>
                    <Button icon={Pencil} onClick={() => edit(item)} disabled={pending}>
                      编辑
                    </Button>
                    <Button
                      title="删除自动化"
                      icon={Trash2}
                      onClick={() => propose('remove', item)}
                      disabled={pending}
                    />
                  </div>
                </div>
                <b>运行记录</b>
                {!item.log.length && <small>尚未运行</small>}
                {item.log.map((entry) => (
                  <Result
                    entry={entry}
                    key={entry.id}
                    go={(id) => {
                      close()
                      select(id)
                    }}
                  />
                ))}
              </>
            ) : (
              <>
                <div className="ext-intro">
                  <b>我的任务</b>
                  <small>{content?.zone}</small>
                </div>
                {content?.items.map((r) => (
                  <Button
                    className="ext-task"
                    key={r.id}
                    disabled={pending}
                    onClick={() => {
                      view(r.id)
                      if (r.unread) load('seen', r)
                    }}
                  >
                    <span className="ext-icon">
                      <CalendarDays size={19} />
                    </span>
                    <span>
                      <strong className="cut">{r.name}</strong>
                      <small>
                        {schedule(r)} · {r.enabled ? '下次 ' + stamp(r.next) : '已暂停'}
                      </small>
                    </span>
                    {r.unread && <span className="ext-unread">新</span>}
                    <ChevronRight size={16} />
                  </Button>
                ))}
                {!content?.items.length && (
                  <div className="ext-empty">
                    <Clock3 size={23} />
                    <span>{content ? '还没有任务' : '正在读取…'}</span>
                  </div>
                )}
              </>
            )}
            <small>
              任务保存在这台 Mac，需本机服务运行。休眠或离线超过 10 分钟的任务会跳过。提醒只显示在应用内。
            </small>
          </section>
        )}
      </div>
      {confirm && (
        <section
          className="ext-confirm"
          ref={(el) => {
            if (el) el.scrollIntoView({ block: 'nearest' })
          }}
        >
          <p>
            <CircleAlert size={17} />
            {confirm.action === 'remove'
              ? '删除这项自动化及其运行记录？已有对话会保留。'
              : (confirm.action === 'run' ? '现在执行一次' : '按 ' + schedule(confirm.r) + ' 执行') +
                '，在 ' +
                (projects.find((p) => p.id === confirm.r.project)?.name || '所选项目') +
                ' 中，向 ' +
                confirm.r.model +
                ' 发送检查要求和相关项目内容。可多次调用工具和模型，消耗 Codex 额度。'}
          </p>
          <div className="ext-end">
            <Button disabled={pending} onClick={() => ask(null)}>
              返回
            </Button>
            <Button
              className="primary"
              disabled={pending}
              icon={Check}
              onClick={() => load(confirm.action, confirm.r, { ...confirm.values, confirm: true })}
            >
              {confirm.action === 'remove' ? '确认删除' : confirm.action === 'run' ? '确认运行' : '确认启用'}
            </Button>
          </div>
        </section>
      )}
      {error && (
        <div className="ext-error" role="alert">
          {error}
        </div>
      )}
    </Sheet>
  )
}
