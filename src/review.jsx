import React, { useState } from 'react'
import { Check, ChevronDown, CircleHelp, LoaderCircle, ScanSearch, TriangleAlert, X } from 'lucide-react'
import { Avatar, Button, Clipboard, directIds, Rich } from './common'

const remembered = () => localStorage.reviewer || ''
// Ask another member to read a finished answer. One press uses the reviewer
// chosen last time; the arrow picks someone else.
export function ReviewButton({ m, agents, act, prominent, disabled }) {
  const [open, setOpen] = useState(false)
  const options = agents.filter(
    (a) => directIds.includes(a.id) && a.id !== m.author && !a.disabled && a.models?.length,
  )
  if (!options.length) return null
  const chosen =
    options.find((a) => a.id === remembered()) ||
    options.find((a) => a.id === (m.author === 'codex' ? 'antigravity' : 'codex')) ||
    options[0]
  const start = (a) => {
    setOpen(false)
    localStorage.reviewer = a.id
    act('review', { seq: m.seq, member: a.id })
  }
  const note = '只读审查，会把这轮要求、回复和项目里未提交的改动发给它，使用它自己的额度'
  return (
    <span
      className={'review-start' + (prominent ? ' prominent' : '')}
      onBlur={(ev) => !ev.currentTarget.contains(ev.relatedTarget) && setOpen(false)}
      onKeyDown={(ev) => ev.key === 'Escape' && setOpen(false)}
    >
      <Button icon={ScanSearch} title={note} aria-label={'让 ' + chosen.name + ' 审一下'} disabled={disabled} onClick={() => start(chosen)}>
        让 {chosen.name} 审一下
      </Button>
      {options.length > 1 && (
        <Button
          icon={ChevronDown}
          title="换一位审查"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen(!open)}
        />
      )}
      {open && (
        <span className="review-menu" role="menu">
          {options.map((a) => (
            <button type="button" role="menuitem" key={a.id} onClick={() => start(a)}>
              <Avatar id={a.id} />
              {a.name}
            </button>
          ))}
          <small>{note}。</small>
        </span>
      )}
    </span>
  )
}

const verdicts = {
  passed: ['没有发现问题', Check],
  failed: ['建议修改', TriangleAlert],
  unclear: ['没有明确结论', CircleHelp],
}
export function Reviews({ reviews, agent, act, quote }) {
  return reviews.map((v) => {
    const [label, Icon] = verdicts[v.verdict] || []
    const name = agent(v.member).name
    if (v.state !== 'done')
      return (
        <div className={'review-card ' + v.state} key={v.id} role="status">
          {v.state === 'running' ? <LoaderCircle size={14} /> : <X size={14} />}
          <b>{name}</b>
          <span>
            {v.state === 'running' ? '正在只读审查…' : v.state === 'stopped' ? '审查已停止' : '审查没有完成：' + v.issue}
          </span>
          {v.state === 'running' && <Button onClick={() => act('reviewStop', { review: v.id })}>停止</Button>}
        </div>
      )
    return (
      <details className={'review-card done ' + v.verdict} key={v.id} open={v.verdict !== 'passed'}>
        <summary>
          <Icon size={14} />
          <b>{name} 的审查意见</b>
          <span>{label}</span>
        </summary>
        <Rich body={v.body} />
        <footer>
          <Button className="outline" onClick={() => quote(v)}>
            引用意见，让它修改
          </Button>
          <Clipboard body={v.body} />
          <small>只保存在这里，不会自动发给原来的成员。</small>
        </footer>
      </details>
    )
  })
}
