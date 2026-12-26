import React, { useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, Download, Ellipsis, FolderClosed, HardDriveDownload, ListChecks, RotateCcw, Trash2 } from 'lucide-react'
import { api, Button, date, Sheet } from './common'
import { Menu } from './choices'
import { flushDrafts } from './drafts'
import { sources } from './projects'
import './library.css'

const when = (at) =>
  new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const size = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1000)) + ' KB')
const kept = '官方客户端里的原会话不受影响。'

// The Mac app has its own save panel; a browser downloads the file.
export async function exportConversation(run, id) {
  const { name, text } = await run('export', { id })
  const host = window.webkit?.messageHandlers?.okhPreview
  if (host) return host.postMessage({ cmd: 'save', name, text })
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
  link.download = name
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export function MoreActions({ r, act, run, toast, open }) {
  const [anchor, set] = useState(null)
  const choose = (fn) => () => {
    set(null)
    fn()
  }
  return (
    <>
      <Button
        icon={Ellipsis}
        title="更多操作"
        aria-expanded={!!anchor}
        onClick={(ev) => set(anchor ? null : ev.currentTarget)}
      />
      {anchor && (
        <Menu anchor={anchor} label="更多操作" className="open-method" close={() => set(null)}>
          <Button
            className="choice"
            icon={Download}
            onClick={choose(() => exportConversation(run, r.id).catch((err) => toast(err.message)))}
          >
            导出为 Markdown
          </Button>
          <Button
            className="choice"
            icon={r.archived ? ArchiveRestore : Archive}
            onClick={choose(() => act('library', { action: r.archived ? 'unarchive' : 'archive', ids: [r.id] }))}
          >
            {r.archived ? '取消归档' : '归档'}
          </Button>
          <Button className="choice danger" icon={Trash2} onClick={choose(() => open('delete'))}>
            删除…
          </Button>
          <Button className="choice" icon={ListChecks} onClick={choose(() => open('library'))}>
            整理全部对话
          </Button>
        </Menu>
      )}
    </>
  )
}

export function DeleteConversation({ r, run, close, done }) {
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  async function submit() {
    lock(true)
    fail('')
    try {
      await run('library', { action: 'delete', ids: [r.id] })
      done()
    } catch (err) {
      fail(err.message)
      lock(false)
    }
  }
  return (
    <Sheet title="删除这条对话？" close={close}>
      <div className="switch-dialog">
        <b>{r.topic}</b>
        <p>会移到「最近删除」，30 天内可以恢复。{kept}</p>
        {error && <p role="alert" className="form-error">{error}</p>}
        <footer>
          <Button disabled={busy} onClick={close}>取消</Button>
          <Button disabled={busy} className="primary" onClick={submit}>{busy ? '正在删除…' : '确认删除'}</Button>
        </footer>
      </div>
    </Sheet>
  )
}

const tabs = [
  ['open', '全部对话'],
  ['archived', '已归档'],
  ['deleted', '最近删除'],
]
export function Library({ data, run, select, current, close }) {
  const [tab, show] = useState('open')
  const [picked, pick] = useState([])
  const [filter, setFilter] = useState('')
  const [deleted, setDeleted] = useState(null)
  const [asking, ask] = useState('')
  const [busy, lock] = useState(false)
  const [message, say] = useState(null)
  const load = () => api('library').then((v) => setDeleted(v.deleted), (err) => say({ error: true, text: err.message }))
  useEffect(() => void load(), [])
  const project = (id) => data.projects.find((p) => p.id === id)?.name
  const member = (id) =>
    id === 'claude-history' ? 'Claude' : data.agents.find((a) => a.id === id)?.name || id
  const about = (t) =>
    [
      t.group || t.kind === 'meeting' ? '群聊' : (t.members || []).map(member).join('、'),
      project(t.project),
      t.origin && !t.origin.detached && '来自 ' + (sources[t.origin.source] || t.origin.source),
    ]
      .filter(Boolean)
      .join(' · ')
  const source =
    tab === 'deleted'
      ? deleted || []
      : data.rooms.filter((t) => !t.sideOf && !!t.archived === (tab === 'archived')).sort((a, b) => b.updated - a.updated)
  const items = source.filter((t) => t.topic.toLowerCase().includes(filter.trim().toLowerCase()))
  const chosen = items.filter((t) => picked.includes(t.id)).slice(0, 500)
  const ids = chosen.map((t) => t.id)
  const go = (next) => {
    show(next)
    pick([])
    ask('')
    say(null)
  }
  async function submit(action, done) {
    lock(true)
    say(null)
    try {
      const v = await run('library', { action, ids, ...(action === 'purge' ? { confirm: true } : {}) })
      setDeleted(v.deleted)
      pick([])
      say({ text: done })
      if (action === 'delete' && ids.includes(current)) select('')
    } catch (err) {
      say({ error: true, text: err.message })
    } finally {
      ask('')
      lock(false)
    }
  }
  const n = ids.length
  return (
    <Sheet title="整理对话" close={close}>
      <div className="library">
        <div className="switch-mode" role="group" aria-label="对话范围">
          {tabs.map(([key, label]) => (
            <Button key={key} aria-pressed={tab === key} onClick={() => go(key)}>
              {label}
              {key === 'deleted' && deleted?.length > 0 && ' · ' + deleted.length}
            </Button>
          ))}
        </div>
        <div className="row library-tools">
          <label className="check">
            <input
              type="checkbox"
              checked={n > 0 && n === Math.min(items.length, 500)}
              disabled={!items.length || busy}
              onChange={(ev) => pick(ev.target.checked ? items.map((t) => t.id) : [])}
            />
            {n ? '已选 ' + n + ' 条' : '全选'}
          </label>
          <input
            type="search"
            aria-label="按标题筛选"
            placeholder="按标题筛选"
            value={filter}
            onChange={(ev) => setFilter(ev.target.value)}
          />
        </div>
        <ul className="library-list">
          {items.map((t) => (
            <li key={t.id}>
              <label>
                <input
                  type="checkbox"
                  checked={picked.includes(t.id)}
                  disabled={busy}
                  onChange={(ev) => pick(ev.target.checked ? [...picked, t.id] : picked.filter((id) => id !== t.id))}
                />
                <span>
                  <b className="cut">{t.topic}</b>
                  <small className="cut">
                    {about(t)}
                    {tab === 'deleted' && t.messages != null && ' · ' + t.messages + ' 条消息'}
                  </small>
                </span>
                <small>
                  {tab === 'deleted'
                    ? '还剩 ' + Math.max(1, Math.ceil((t.until - Date.now()) / 864e5)) + ' 天'
                    : date(t.updated)}
                </small>
              </label>
            </li>
          ))}
          {!items.length && (
            <li className="library-empty">
              {filter ? '没有匹配的对话' : tab === 'deleted' ? '最近没有删除过对话' : tab === 'archived' ? '还没有归档的对话' : '还没有对话'}
            </li>
          )}
        </ul>
        {message && (
          <p role={message.error ? 'alert' : 'status'} className={message.error ? 'form-error' : ''}>
            {message.text}
          </p>
        )}
        <footer>
          <small>
            {asking === 'delete'
              ? '移到「最近删除」，30 天内可以恢复。' + kept
              : asking === 'purge'
                ? '永久删除后无法在这里恢复。已有的备份里仍会保留，直到备份被新的替换。'
                : tab === 'deleted'
                  ? '30 天后自动永久删除。'
                  : tab === 'archived'
                    ? '归档的对话不在侧栏显示，仍能搜到，继续发消息会自动移回。'
                    : '归档只是收起来，删除会先放进「最近删除」。'}
          </small>
          {asking ? (
            <>
              <Button disabled={busy} onClick={() => ask('')}>取消</Button>
              <Button
                className="primary"
                disabled={busy || !n}
                onClick={() =>
                  asking === 'delete'
                    ? submit('delete', '已删除 ' + n + ' 条，可在「最近删除」里恢复')
                    : submit('purge', '已永久删除 ' + n + ' 条')
                }
              >
                {asking === 'delete' ? '确认删除 ' : '确认永久删除 '}
                {n} 条
              </Button>
            </>
          ) : tab === 'deleted' ? (
            <>
              <Button icon={Trash2} disabled={busy || !n} onClick={() => ask('purge')}>永久删除</Button>
              <Button icon={RotateCcw} className="primary" disabled={busy || !n} onClick={() => submit('restore', '已恢复 ' + n + ' 条')}>
                恢复
              </Button>
            </>
          ) : (
            <>
              <Button icon={Trash2} disabled={busy || !n} onClick={() => ask('delete')}>删除</Button>
              {tab === 'archived' ? (
                <Button icon={ArchiveRestore} className="primary" disabled={busy || !n} onClick={() => submit('unarchive', '已移回侧栏')}>
                  取消归档
                </Button>
              ) : (
                <Button icon={Archive} className="primary" disabled={busy || !n} onClick={() => submit('archive', '已归档 ' + n + ' 条')}>
                  归档
                </Button>
              )}
            </>
          )}
        </footer>
      </div>
    </Sheet>
  )
}

const kinds = { daily: '自动', manual: '手动', before: '恢复前' }
export function BackupSettings() {
  const [v, set] = useState(null)
  const [asking, ask] = useState('')
  const [busy, lock] = useState('')
  const [error, fail] = useState('')
  const box = useRef()
  const load = async (change = {}) => {
    lock(change.action || 'read')
    fail('')
    try {
      set(await api('backups', change))
      if (change.action !== 'restore') return
      // Everything on the page belongs to the data that was just replaced.
      flushDrafts()
      location.reload()
    } catch (err) {
      fail(err.message)
    } finally {
      lock('')
      ask('')
    }
  }
  useEffect(() => void load(), [])
  if (!v) return error ? <p role="alert">{error}</p> : null
  const last = v.items[0]
  return (
    <div className="desktop-connection backup-settings" ref={box}>
      <div className="row">
        <b>备份</b>
        <small>{last ? '最近一次 ' + when(last.at) : '还没有备份'}</small>
        <Button icon={HardDriveDownload} disabled={!!busy} onClick={() => load({ action: 'create' })}>
          {busy === 'create' ? '正在备份…' : '立即备份'}
        </Button>
      </div>
      <small>
        每天自动备份一次对话、附件和设置，保留最近 7 份，只存在本机。登录信息不在备份里。
      </small>
      {v.issue && <p role="alert" className="form-error">{v.issue}</p>}
      {v.items.length > 0 && (
        <details>
          <summary>查看和恢复 · {v.items.length}</summary>
          <ul className="backup-list">
            {v.items.map((item) => (
              <li key={item.file}>
                <span>
                  <b>{when(item.at)}</b>
                  <small>
                    {kinds[item.kind]} · {item.damaged ? '已损坏' : item.rooms + ' 条对话 · ' + size(item.bytes)}
                  </small>
                </span>
                {!item.damaged &&
                  (asking === item.file ? (
                    <div className="backup-confirm">
                      <small>现在的对话和设置会换成这一份，换之前会再备份一次。</small>
                      <Button disabled={!!busy} onClick={() => ask('')}>取消</Button>
                      <Button
                        className="primary"
                        disabled={!!busy}
                        onClick={() => load({ action: 'restore', file: item.file, confirm: true })}
                      >
                        {busy === 'restore' ? '正在恢复…' : '确认恢复'}
                      </Button>
                    </div>
                  ) : (
                    <Button disabled={!!busy} onClick={() => ask(item.file)}>恢复到这一份</Button>
                  ))}
              </li>
            ))}
          </ul>
          <small className="path"><FolderClosed size={13} /> {v.folder}</small>
        </details>
      )}
      {error && <p role="alert" className="form-error">{error}</p>}
    </div>
  )
}
