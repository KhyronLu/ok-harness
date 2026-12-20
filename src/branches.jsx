import React, { useEffect, useState, useRef } from 'react'
import { Box, GitBranch, ChevronDown, Check, ArrowLeft, Copy, Search, RefreshCw } from 'lucide-react'
import { api, Button, Sheet } from './common'
import { Menu } from './choices'

export function Branches({ project, toast }) {
  const [data, update] = useState(null),
    [el, setEl] = useState(null)
  const [filter, setFilter] = useState(''),
    [remote, setRemote] = useState(false)
  const [target, confirm] = useState(),
    [error, warn] = useState(''),
    [busy, wait] = useState(false)
  const last = useRef(0),
    serial = useRef(0)
  async function refresh(onOpen = false) {
    const n = ++serial.current
    try {
      const next = await api('branches', { project: project.id })
      if (n === serial.current) {
        update(next)
        if (!next.git) {
          setEl(null)
          if (onOpen) toast('此项目没有可选择的 Git 分支')
        }
        last.current = Date.now()
      }
    } catch (err) {
      if (n === serial.current && (el || onOpen)) {
        if (onOpen && !data) setEl(null)
        toast(err.message)
      }
    }
  }
  useEffect(() => {
    if (project.deferGit) {
      // After a deliberate branch switch, keep showing the new branch.
      if (last.current) refresh()
      return () => {
        serial.current++
      }
    }
    refresh()
    const focus = () => {
      if (Date.now() - last.current > 5000) refresh()
    }
    window.addEventListener('focus', focus)
    return () => {
      serial.current++
      window.removeEventListener('focus', focus)
    }
  }, [project.id, project.branch, project.branchVersion, project.deferGit])
  if (!data?.git && (!project.deferGit || data)) return null
  const { current, local, revision } = data || { current: project.branch || '查看分支', local: [] }
  const all = remote && data ? data.remote.map((name) => ({ name })) : local
  const shown = all.filter((b) => b.name.toLowerCase().includes(filter.trim().toLowerCase()))
  const close = () => setEl(null)
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text)
      toast('已复制分支名')
      close()
    } catch {
      toast('无法使用剪贴板，请手动复制')
    }
  }
  const commit = async () => {
    wait(true)
    try {
      const result = await api('switchBranch', { project: project.id, ...target, confirm: true })
      serial.current++
      update(result)
      confirm(null)
      toast('已切到 ' + result.current)
    } catch (e) {
      warn(e.message)
      refresh()
    } finally {
      wait(false)
    }
  }
  return (
    <div className="branch-line">
      <span title={project.name}>
        <Box size={14} />
        <span className="cut">{project.name}</span>
      </span>
      <Button
        icon={GitBranch}
        title="选择 Git 分支"
        aria-expanded={!!el}
        onClick={(e) => {
          setRemote(false)
          setFilter('')
          setEl(el ? null : e.currentTarget)
          if (!el) refresh(true)
        }}
      >
        <span className="cut">{current || 'HEAD · ' + revision.slice(0, 7)}</span>
        {data && <small>{local.length}</small>}
        <ChevronDown size={12} />
      </Button>
      {el && data?.git && (
        <Menu anchor={el} close={close} align="left" label="项目分支" className="branch-menu">
          <div className="cap">
            <Search />
            <input
              autoFocus
              className="model-search"
              type="search"
              aria-label="搜索分支"
              placeholder="搜索分支…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <Button title="刷新分支" icon={RefreshCw} onClick={() => refresh()} />
          </div>
          <div className="branch-tabs">
            <Button aria-pressed={!remote} onClick={() => setRemote(false)}>
              本地 {local.length}
            </Button>
            <Button aria-pressed={remote} onClick={() => setRemote(true)}>
              远程跟踪 {data.remote.length}
            </Button>
          </div>
          <div className="pick-list">
            {!shown.length && <p>没有匹配的分支</p>}
            {shown.map((b) => (
              <Button
                key={b.name}
                className="choice"
                title={(remote ? '复制 ' : '切换到 ') + b.name}
                disabled={!remote && (b.inUse || !current || b.name === current || !revision)}
                aria-pressed={!remote && current === b.name}
                onClick={() => {
                  if (remote) return copy(b.name)
                  close()
                  warn('')
                  confirm({ name: b.name, oid: b.oid, current, revision })
                }}
              >
                <span>{b.name}</span>
                <span className="spacer" />
                {remote ? (
                  <Copy size={14} />
                ) : b.name === current ? (
                  <Check size={17} />
                ) : b.inUse ? (
                  <small>使用中</small>
                ) : null}
              </Button>
            ))}
          </div>
          {remote ? (
            <p>本机已记录的远程分支，点击复制名称。</p>
          ) : (
            current && (
              <div className="pick-foot">
                <Button icon={Copy} onClick={() => copy(current)}>
                  复制分支名称
                </Button>
              </div>
            )
          )}
        </Menu>
      )}
      {target && (
        <Sheet
          title="切换 Git 分支"
          close={() => {
            if (!busy) confirm(null)
          }}
        >
          <div className="switch-dialog">
            <small>{project.name} · 当前工作树</small>
            <div>
              <GitBranch size={17} />
              <b>{target.current}</b>
              <ArrowLeft style={{ transform: 'rotate(180deg)' }} size={16} />
              <b>{target.name}</b>
            </div>
            <p>
              这会切换整个项目的本地文件，同一工作树中的对话和编辑器都会受影响。有未提交的改动时会停止，不会自动暂存、合并或推送。
            </p>
            {error && <p role="alert">{error}</p>}
            <footer>
              <Button disabled={busy} onClick={() => confirm(null)}>
                取消
              </Button>
              <Button disabled={busy || !!error} className="primary" onClick={commit}>
                {busy ? '正在检查…' : '确认切换'}
              </Button>
            </footer>
          </div>
        </Sheet>
      )}
    </div>
  )
}
