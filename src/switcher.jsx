import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { date } from './common'
import './library.css'

export const mac = /Mac|iPhone|iPad/.test(navigator.platform)
// Letters are matched by position too, so they work with a Chinese input
// method and other keyboard layouts.
const keys = {
  switcher: { text: ['⌘K', 'Ctrl+K'], match: (e) => !e.shiftKey && (e.key.toLowerCase() === 'k' || e.code === 'KeyK') },
  fresh: { text: ['⇧⌘O', 'Ctrl+Shift+O'], match: (e) => e.shiftKey && (e.key.toLowerCase() === 'o' || e.code === 'KeyO') },
  sidebar: { text: ['⌘\\', 'Ctrl+\\'], match: (e) => !e.shiftKey && (e.key === '\\' || e.code === 'Backslash') },
  settings: { text: ['⌘,', 'Ctrl+,'], match: (e) => !e.shiftKey && (e.key === ',' || e.code === 'Comma') },
}
export const shortcut = (name) => keys[name].text[mac ? 0 : 1]

export function useShortcuts(actions) {
  const latest = useRef()
  latest.current = actions
  useEffect(() => {
    const press = (e) => {
      // On a Mac, Ctrl+K belongs to text editing.
      if (e.isComposing || e.altKey || e.repeat || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return
      const name = Object.keys(keys).find((k) => latest.current[k] && keys[k].match(e))
      if (!name) return
      const dialog = document.querySelector('dialog[open]')
      if (dialog && !(name === 'switcher' && dialog.classList.contains('switcher'))) return
      e.preventDefault()
      latest.current[name]()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])
}

// Every word must appear, in the title, the project or the members.
export const matches = (text, query) => {
  const all = text.toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => all.includes(w))
}

export function Switcher({ data, agent, current, commands, select, close }) {
  const [query, search] = useState('')
  const [at, move] = useState(0)
  const ref = useRef(), list = useRef()
  useEffect(() => {
    const d = ref.current
    d.showModal()
    return () => d.close()
  }, [])
  const rows = useMemo(() => {
    const project = (id) => data.projects.find((p) => p.id === id)?.name || ''
    const rooms = data.rooms
      .filter((t) => !t.sideOf)
      .sort((a, b) => Number(!!b.awaitingApproval) - Number(!!a.awaitingApproval) || b.updated - a.updated)
      .map((t) => ({
        id: t.id,
        title: t.topic,
        note: [t.members.map((m) => agent(m).name).join('、'), project(t.project)].filter(Boolean).join(' · '),
        side: t.id === current ? '当前' : t.awaitingApproval ? '等待审批' : t.archived ? '已归档' : date(t.updated),
        archived: t.archived,
        run: () => select(t.id),
      }))
    const actions = commands.map((c) => ({ ...c, id: 'cmd:' + c.title, side: c.keys || '' }))
    if (!query.trim()) return [...rooms.filter((t) => !t.archived && t.id !== current).slice(0, 9), ...actions]
    return [...rooms, ...actions].filter((x) => matches(x.title + ' ' + (x.note || ''), query)).slice(0, 40)
  }, [data.rooms, data.projects, commands, query, current])
  const active = Math.min(at, Math.max(0, rows.length - 1))
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active, rows])
  const choose = (row) => {
    if (!row) return
    close()
    row.run()
  }
  return (
    <dialog
      ref={ref}
      className="switcher"
      aria-label="快速切换"
      onCancel={close}
      onClick={(e) => e.target === ref.current && close()}
    >
      <article>
        <label>
          <Search size={17} />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="switcher-list"
            aria-activedescendant={rows.length ? 'switcher-' + active : undefined}
            placeholder="跳到对话，或输入要做的事"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              move(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                if (rows.length) move((active + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                choose(rows[active])
              }
            }}
          />
        </label>
        <ul id="switcher-list" role="listbox" aria-label="结果" ref={list}>
          {rows.map((row, i) => (
            <li
              key={row.id}
              id={'switcher-' + i}
              role="option"
              aria-selected={i === active}
              onPointerMove={() => i !== active && move(i)}
              onClick={() => choose(row)}
            >
              {row.icon && <row.icon size={16} />}
              <span className="cut">{row.title}</span>
              {row.note && <small className="cut">{row.note}</small>}
              <small className="side">{row.side}</small>
            </li>
          ))}
        </ul>
        {!rows.length && <p>没有匹配的对话。聊天内容可以在侧栏搜索。</p>}
      </article>
    </dialog>
  )
}
