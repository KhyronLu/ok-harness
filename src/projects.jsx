import React, { useEffect, useState, useRef } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderClosed,
  FolderOpen,
  FolderPlus,
  SquarePen,
  RefreshCw,
  Plus,
  CalendarDays,
  MessageCircle,
  MessagesSquare,
  Layers3,
  UsersRound,
} from 'lucide-react'
import { Button, Sheet, api, Clipboard } from './common'

const sources = {
  codex: 'Codex',
  antigravity: 'Antigravity',
  claude: 'Claude Desktop',
  orca: 'Orca',
  local: 'OK Harness',
}
const sourceOf = (t) => t.source || t.origin?.source || 'local'
function ProjectRow({ p, active, data, select, id, open, compose, run, toast, query, mergeMeetings }) {
  const storage = 'expanded:' + p.repo
  const [expanded, toggle] = useState(() => localStorage.getItem(storage) === 'yes' || active)
  const [history, store] = useState({ items: [] })
  const [fetching, wait] = useState(false)
  const [pending, set] = useState('')
  const [limit, more] = useState(12)
  const [filter, filterBy] = useState('')
  const [archived, includeArchive] = useState(false)
  const [reload, setReload] = useState(0)
  const searching = !!query.trim(),
    visible = expanded || searching
  const branches = data.projects.filter((w) => w.repo === p.repo && w.path && !w.alias)
  const signature = JSON.stringify(branches.map((w) => w.id))
  const loadedAt = useRef(0)
  const sequence = useRef(0)
  function expand(value) {
    toggle(value)
    localStorage.setItem(storage, value ? 'yes' : 'no')
  }
  useEffect(() => {
    if (active) expand(true)
  }, [active])
  useEffect(() => {
    if (!visible || !p.path || !data.local) return
    const seq = ++sequence.current
    let fetchingNow = false
    const refresh = async () => {
      if (fetchingNow) return
      fetchingNow = true
      wait(true)
      const rows = new Map(),
        unavailable = new Set()
      try {
        for (const project of branches) {
          for (const hidden of archived ? [false, true] : [false]) {
            let cursor = null
            const seen = new Set()
            do {
              const page = await api('projectThreads', { project: project.id, cursor, archived: hidden })
              if (sequence.current !== seq) return
              page.items.forEach((t) => rows.set(t.source + t.id, t))
              for (const name of page.unavailable || []) unavailable.add(name)
              cursor = page.cursor
              if (cursor && seen.has(cursor)) throw new Error('历史分页中断，请重试')
              seen.add(cursor)
            } while (cursor)
          }
        }
        if (seq === sequence.current) {
          loadedAt.current = Date.now()
          store({ items: [...rows.values()], unavailable: [...unavailable] })
        }
      } catch (err) {
        if (seq === sequence.current) store((old) => ({ ...old, error: err.message }))
      } finally {
        fetchingNow = false
        if (seq === sequence.current) wait(false)
      }
    }
    refresh()
    // Discover new native threads without repeatedly walking all pages,
    // waking Orca, or importing messages from rooms the user hasn't opened.
    const recent = async () => {
      if (document.hidden || fetchingNow || Date.now() - loadedAt.current < 5000) return
      if (!active || !expanded) {
        if (Date.now() - loadedAt.current > 30000) void refresh()
        return
      }
      fetchingNow = true
      try {
        const items = []
        for (const project of branches) {
          const page = await api('projectThreads', { project: project.id, recent: true })
          if (sequence.current !== seq) return
          items.push(...page.items)
        }
        loadedAt.current = Date.now()
        store((old) => {
          const rows = new Map(old.items.map((t) => [t.source + t.id, t]))
          for (const item of items) rows.set(item.source + item.id, item)
          return { ...old, items: [...rows.values()] }
        })
      } catch {
        // A transient error must not remove existing threads.
      } finally {
        fetchingNow = false
      }
    }
    const timer = active && expanded ? setInterval(recent, 15000) : null
    window.addEventListener('focus', recent)
    return () => {
      sequence.current++
      clearInterval(timer)
      window.removeEventListener('focus', recent)
    }
  }, [visible, active, expanded, p.id, signature, archived, reload, data.local])
  const local = data.rooms.filter((r) => data.projects.some((w) => w.id === r.project && w.repo === p.repo))
  const find = (t) =>
    local.some(
      (r) =>
        (r.origin?.source === t.source && r.origin?.id === t.id) ||
        (t.source === 'orca' && (r.session === t.id || r.previousSessions?.includes(t.id))),
    )
  const merged = [...local.map((r) => ({ ...r, title: r.topic })), ...history.items.filter((t) => !find(t))]
    .sort((a, b) => Number(!!b.pin) - Number(!!a.pin) || b.updated - a.updated)
    .filter((t) => t.title.toLowerCase().includes(query.trim().toLowerCase()))
  const counts = Object.entries(sources)
    .map(([value, label]) => ({ value, label, n: merged.filter((t) => sourceOf(t) === value).length }))
    .filter((f) => f.n)
  const matches = filter ? merged.filter((t) => sourceOf(t) === filter) : merged
  async function choose(t) {
    if (!t.source) return select(t.id)
    if (pending) return
    set(t.id)
    try {
      await run('importHistory', { project: t.project, source: t.source, thread: t.id, archived: t.archived })
    } catch (err) {
      toast(err.message)
    } finally {
      set('')
    }
  }
  const writing = active && !id
  const showCount = searching ? matches.length : Math.max(limit, matches.findIndex((t) => t.id === id) + 1)
  return (
    <div className="project">
      <div className={'project-row' + (writing ? ' writing' : '')}>
        <Button
          icon={expanded ? FolderOpen : FolderClosed}
          aria-expanded={expanded}
          title={p.name}
          onClick={() => expand(!expanded)}
        >
          <span className="cut">{p.name}</span>
        </Button>
        <Button icon={Ellipsis} title={p.name + ' 的项目选项'} onClick={() => open('project', p)} />
        <Button
          icon={SquarePen}
          title={'在 ' + p.name + ' 新建对话'}
          onClick={() => {
            expand(true)
            compose(p)
          }}
        />
      </div>
      {visible && (
        <div className="children">
          {(counts.length > 1 || filter) && (
            <div className="source-filter">
              <select
                aria-label={p.name + ' 的对话来源'}
                value={filter}
                onChange={(e) => {
                  filterBy(e.target.value)
                  more(12)
                }}
              >
                <option value="">全部来源 · {merged.length}</option>
                {counts.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label} · {o.n}
                  </option>
                ))}
                {filter && !counts.some((x) => x.value === filter) && (
                  <option value={filter}>{sources[filter]} · 0</option>
                )}
              </select>
            </div>
          )}
          {matches.slice(0, showCount).map((t) => {
            const type = t.source || t.origin?.source
            const from =
              t.archived || t.origin?.archived ? '已归档' : type === 'claude' ? 'Claude' : sources[type] || ''
            return (
              <Button
                key={(t.source || 'local') + t.id}
                className={id === t.id ? 'selected' : ''}
                aria-current={id === t.id ? 'page' : undefined}
                title={t.title}
                disabled={!!pending && !!t.source}
                onClick={() => choose(t)}
              >
                {t.group || (mergeMeetings && t.kind === 'meeting') ? (
                  <MessagesSquare size={14} />
                ) : (
                  t.kind === 'meeting' && <CalendarDays size={14} />
                )}
                <span className="cut">{pending === t.id ? '正在打开…' : t.title}</span>
                {from && <small>{from}</small>}
              </Button>
            )
          })}
          {!matches.length && !fetching && !query && !filter && (
            <Button className="empty-project" icon={Plus} onClick={() => compose(p)}>
              新建第一条对话
            </Button>
          )}
          {!matches.length && !fetching && (query || filter) && <small>没有匹配的会话</small>}
          {fetching && <small role="status">正在读取对话…</small>}
          {matches.length > showCount && (
            <Button className="more-chats" onClick={() => more((n) => n + 30)}>
              还有 {matches.length - showCount} 条对话
            </Button>
          )}
          {data.local && p.path && (
            <div className="archive-actions">
              <Button
                className="more-chats"
                onClick={() => {
                  includeArchive(!archived)
                  more(12)
                }}
              >
                {archived ? '隐藏归档' : '查看归档'}
              </Button>
              <Button
                icon={RefreshCw}
                title={'刷新 ' + p.name + ' 的会话'}
                disabled={fetching}
                onClick={() => setReload((v) => v + 1)}
              />
            </div>
          )}
          {(history.error || history.unavailable?.length > 0) && (
            <Button className="more-chats" icon={RefreshCw} onClick={() => setReload((v) => v + 1)}>
              {history.error || history.unavailable.join('、') + ' 暂不可用'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
export function ProjectTree(props) {
  const { data, activeProject, open } = props
  const [expanded, set] = useState(() => localStorage.projects !== 'closed')
  useEffect(() => {
    if (activeProject) {
      set(true)
      localStorage.projects = 'open'
    }
  }, [activeProject])
  const roots = data.projects.filter((p) => p.main)
  return (
    <section className="projects">
      <h4>
        <Button
          aria-expanded={expanded}
          onClick={() => {
            set(!expanded)
            localStorage.projects = expanded ? 'closed' : 'open'
          }}
        >
          项目 {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </Button>
        {data.local && (
          <Button
            icon={FolderPlus}
            title="新建项目"
            className="add-project"
            onClick={() => open('projectAdd')}
          >
            新建项目
          </Button>
        )}
      </h4>
      {expanded &&
        roots.map((p) => (
          <ProjectRow
            key={p.id}
            {...props}
            p={p}
            active={data.projects.some((w) => w.repo === p.repo && w.id === activeProject)}
          />
        ))}
      {expanded && !roots.length && <small className="empty-tip">创建项目，或添加已有文件夹。</small>}
    </section>
  )
}
export function ProjectDialog({ item, data, show, run, compose, toast }) {
  const [mode, change] = useState('create'),
    [localOnly, standalone] = useState(false),
    [path, setPath] = useState(''),
    [busy, wait] = useState(false),
    [error, setError] = useState('')
  const close = () => show(null)
  const submit = async (ev) => {
    ev.preventDefault()
    if (busy) return
    const name = ev.target.elements.namedItem('name')?.value
    wait(true)
    setError('')
    try {
      const p = await run('projectAdd', { mode, name, path: path.trim(), localOnly })
      close()
      compose(p)
      // The selected folder and focused composer show that creation succeeded.
    } catch (err) {
      setError(err.message)
    } finally {
      wait(false)
    }
  }
  const invoke = async (op, params) => {
    wait(true)
    setError('')
    try {
      return await run(op, params)
    } catch (err) {
      setError(err.message)
    } finally {
      wait(false)
    }
  }
  if (item)
    return (
      <Sheet title={item.name} close={close}>
        <div className="project-options">
          <div className="row">
            <small className="path">{item.path}</small>
            <Clipboard body={item.path} />
          </div>
          <Button
            icon={MessageCircle}
            onClick={() => {
              close()
              compose(item)
            }}
          >
            新建项目对话
          </Button>
          <Button icon={MessagesSquare} onClick={() => show({ type: 'group', item })}>
            新建项目群聊
          </Button>
          <Button icon={UsersRound} onClick={() => show({ type: 'meeting', item })}>
            新建项目会议
          </Button>
          {item.localOnly ? (
            <small>本机管理 · 项目对话直接调用已安装的 Agent</small>
          ) : (
            <h4>在 Orca 中打开</h4>
          )}
          {data.projects
            .filter((w) => w.repo === item.repo && !w.localOnly)
            .map((w) => (
              <Button
                key={w.id}
                icon={Layers3}
                disabled={busy}
                onClick={async () => {
                  if (await invoke('open', { id: w.id })) close()
                }}
              >
                <span className="cut">{w.branch || w.name}</span>
                <ChevronRight size={16} />
              </Button>
            ))}
          {error && <p role="alert">{error}</p>}
        </div>
      </Sheet>
    )
  return (
    <Sheet title="新建项目" close={close}>
      <form onSubmit={submit}>
        <div className="switch-mode">
          {[
            ['create', '创建空项目'],
            ['import', '添加已有项目'],
          ].map(([key, title]) => (
            <Button
              key={key}
              aria-pressed={key === mode}
              onClick={() => {
                if (key !== mode) {
                  change(key)
                  setPath('')
                  setError('')
                }
              }}
            >
              {title}
            </Button>
          ))}
        </div>
        {mode === 'create' && (
          <label>
            项目名称
            <input required autoFocus name="name" maxLength={100} placeholder="例如，产品原型" />
          </label>
        )}
        <label htmlFor="folder">{mode === 'create' ? '保存到' : '项目文件夹'}</label>
        <div className="row path-picker">
          <input
            id="folder"
            required={mode === 'import'}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={mode === 'create' ? '~/Documents/Codex' : '粘贴路径，或选择文件夹'}
          />
          <Button
            className="outline"
            disabled={busy}
            onClick={async () => {
              const v = await invoke('folder')
              if (v?.path) setPath(v.path)
            }}
          >
            选择文件夹
          </Button>
        </div>
        {data.online ? (
          <label className="row local-choice">
            <input type="checkbox" checked={localOnly} onChange={(e) => standalone(e.target.checked)} />
            只在本机管理，不添加到 Orca
          </label>
        ) : (
          <small>本机管理 · 无需 Orca，可使用直连对话和群聊。</small>
        )}
        <small>
          {mode === 'create'
            ? '新建独立文件夹和本地 Git 仓库，默认分支为 main。不会上传文件。'
            : '可添加 Git 仓库或普通文件夹。普通文件夹支持项目对话，独立工作树需要 Git 分支。'}
        </small>
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <button className="primary" disabled={busy}>
            {busy ? '处理中…' : mode === 'create' ? '创建项目' : '添加项目'}
          </button>
        </footer>
      </form>
    </Sheet>
  )
}
