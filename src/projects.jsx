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
  Layers3,
  UsersRound,
} from 'lucide-react'
import { Button, Sheet, api, Clipboard } from './common'

function ProjectRow({ p, active, data, select, id, open, compose, run, toast, query }) {
  const storage = 'expanded:' + p.repo
  const [expanded, toggle] = useState(() => localStorage.getItem(storage) === 'yes' || active)
  const [history, store] = useState({ items: [] })
  const [fetching, wait] = useState(false)
  const [pending, set] = useState('')
  const [limit, more] = useState(12)
  const [archived, includeArchive] = useState(false)
  const [reload, setReload] = useState(0)
  const searching = !!query.trim(),
    visible = expanded || searching
  const branches = data.projects.filter((w) => w.repo === p.repo && w.path)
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
    const focus = () => {
      if (Date.now() - loadedAt.current > 30000) refresh()
    }
    window.addEventListener('focus', focus)
    return () => {
      sequence.current++
      window.removeEventListener('focus', focus)
    }
  }, [visible, p.id, signature, archived, reload, data.local])
  const local = data.rooms.filter((r) => data.projects.some((w) => w.id === r.project && w.repo === p.repo))
  const find = (t) =>
    local.some(
      (r) =>
        (r.origin?.source === t.source && r.origin?.id === t.id) ||
        (t.source === 'orca' && r.session === t.id),
    )
  const matches = [...local.map((r) => ({ ...r, title: r.topic })), ...history.items.filter((t) => !find(t))]
    .sort((a, b) => Number(!!b.pin) - Number(!!a.pin) || b.updated - a.updated)
    .filter((t) => t.title.toLowerCase().includes(query.trim().toLowerCase()))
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
          {matches.slice(0, showCount).map((t) => {
            const type = t.source || t.origin?.source
            const from =
              t.archived || t.origin?.archived
                ? '已归档'
                : type === 'codex'
                  ? 'Codex'
                  : type === 'orca'
                    ? 'Orca'
                    : ''
            return (
              <Button
                key={(t.source || 'local') + t.id}
                className={id === t.id ? 'selected' : ''}
                aria-current={id === t.id ? 'page' : undefined}
                title={t.title}
                disabled={!!pending && !!t.source}
                onClick={() => choose(t)}
              >
                {t.kind === 'meeting' && <CalendarDays size={14} />}
                <span className="cut">{pending === t.id ? '正在打开…' : t.title}</span>
                {from && <small>{from}</small>}
              </Button>
            )
          })}
          {!matches.length && !fetching && !query && (
            <Button className="empty-project" icon={Plus} onClick={() => compose(p)}>
              新建第一条对话
            </Button>
          )}
          {!matches.length && !fetching && query && <small>没有匹配的会话</small>}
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
      {expanded && !roots.length && (
        <small className="empty-tip">
          {data.online ? '创建项目，或添加已有文件夹。' : '在设置中启动 Orca，即可关联本机项目。'}
        </small>
      )}
    </section>
  )
}
export function ProjectDialog({ item, data, show, run, compose, toast }) {
  const [mode, change] = useState('create'),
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
      const p = await run('projectAdd', { mode, name, path: path.trim() })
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
          <Button icon={UsersRound} onClick={() => show({ type: 'meeting', item })}>
            新建项目会议
          </Button>
          <h4>在 Orca 中打开</h4>
          {data.projects
            .filter((w) => w.repo === item.repo)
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
