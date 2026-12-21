import React, { useState } from 'react'
import { Check, ChevronDown, Folder, MessageCircle, Plus, Search } from 'lucide-react'
import { Menu } from './choices'
import './new-chat-project.css'

const independent = '不在项目中工作'

export function NewChatProject({ data, value, change, create }) {
  const [anchor, setAnchor] = useState(null)
  const [query, search] = useState('')
  const selected = data.projects.find((p) => p.id === value)
  const label = selected?.name || (value ? '重新选择项目' : independent)
  const term = query.trim().toLowerCase()
  const items = anchor
    ? data.projects.filter(
        (p) =>
          !p.offline &&
          [p.name, p.branch, data.local && p.path].some((part) => part && part.toLowerCase().includes(term)),
      )
    : []
  const counts = new Map()
  for (const { name } of items) counts.set(name, (counts.get(name) || 0) + 1)
  const close = () => {
    setAnchor(null)
    search('')
  }
  const pick = (id) => {
    close()
    change(id)
  }
  return (
    <>
      <button
        type="button"
        className="new-project-trigger"
        aria-label={'选择项目，当前' + label}
        title={label}
        aria-expanded={!!anchor}
        aria-haspopup="dialog"
        onClick={(event) => (anchor ? close() : setAnchor(event.currentTarget))}
      >
        {value ? <Folder size={17} /> : <MessageCircle size={17} />}
        <span className="cut">{label}</span>
        <ChevronDown size={15} />
      </button>
      {anchor && (
        <Menu {...{ anchor, close }} align="left" label="选择项目" className="new-project-menu">
          <div className="project-query">
            <Search size={17} />
            <input
              autoFocus
              autoComplete="off"
              aria-label="搜索项目"
              placeholder="搜索项目"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && items.length) {
                  e.preventDefault()
                  pick(items[0].id)
                }
              }}
            />
          </div>
          <div className="pick-list">
            {items.map((p) => (
              <button
                key={p.id}
                className="choice"
                type="button"
                aria-pressed={value === p.id}
                title={(data.local && p.path) || p.name}
                onClick={() => pick(p.id)}
              >
                <Folder size={17} />
                <span className="project-name">
                  <span className="cut">{p.name}</span>
                  {data.local &&
                    p.path &&
                    (counts.get(p.name) > 1 || !p.name.toLowerCase().includes(term)) && (
                      <small>{p.path}</small>
                    )}
                </span>
                {p.branch && <small className="cut">{p.branch}</small>}
                {value === p.id && <Check size={17} />}
              </button>
            ))}
            {!items.length && <p>{term ? '没有匹配的项目' : '还没有项目，可以直接聊天。'}</p>}
          </div>
          <div className="new-project-actions">
            {data.local && (
              <button
                type="button"
                className="choice"
                onClick={() => {
                  close()
                  create()
                }}
              >
                <Plus size={17} />
                新建项目
              </button>
            )}
            <button type="button" className="choice" aria-pressed={!value} onClick={() => pick('')}>
              <MessageCircle size={17} />
              <span>{independent}</span>
              {!value && <Check size={17} />}
            </button>
          </div>
        </Menu>
      )}
    </>
  )
}
