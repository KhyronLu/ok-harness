import React, { useState } from 'react'
import { FileDiff, Undo2, Redo2 } from 'lucide-react'
import { Button } from './common'

// The message a turn belongs to. A turn the Codex desktop service ran has no
// number of ours, so it goes under the last answer written before it ended.
export function placeTurns(messages, turns = []) {
  const at = new Map()
  for (const turn of turns) {
    const seq =
      turn.seq ||
      messages.find((m) => m.undo === turn.id)?.seq ||
      (turn.native && messages.findLast((m) => m.author !== 'me' && m.at >= turn.started - 2000 && m.at <= turn.ended + 5000)?.seq) ||
      // Stopped or failed before an answer: below everything said by then.
      messages.findLast((m) => m.at <= turn.ended + 1000)?.seq
    if (seq) at.set(seq, [...(at.get(seq) || []), turn])
  }
  return at
}
const lines = (stat) => [/([\d,]+) insertion/.exec(stat)?.[1], /([\d,]+) deletion/.exec(stat)?.[1]]
const states = { A: '新增', M: '修改', D: '删除', T: '类型' }

export function TurnChanges({ turn, act, disabled }) {
  const [asking, ask] = useState(false)
  const [busy, lock] = useState(false)
  if (!turn.count) return <small className="team-changes">这一轮没有改动项目文件</small>
  const [added, removed] = lines(turn.stat || '')
  const undone = turn.state === 'undone'
  const go = async () => {
    lock(true)
    await act('turnUndo', { turn: turn.id, confirm: true, redo: undone })
    lock(false)
    ask(false)
  }
  return (
    <div className={'turn-changes' + (undone ? ' undone' : '')}>
      <details className="team-changes">
        <summary>
          <FileDiff size={14} />
          <b>
            {undone ? '已撤销这一轮的' : turn.task ? '「' + turn.task + '」改了' : '这一轮改了'} {turn.count} 个文件
          </b>
          {(added || removed) && (
            <span className="team-change-stat">
              {added ? '+' + added : ''} {removed ? '-' + removed : ''}
            </span>
          )}
          <span className="team-change-open">查看文件</span>
        </summary>
        <ul>
          {turn.files.map((f) => (
            <li key={f.path}>
              <code>{states[f.state] || f.state}</code>
              <span className="cut">{f.path}</span>
            </li>
          ))}
          {turn.count > turn.files.length && <li>……共 {turn.count} 个</li>}
        </ul>
        <small>不含被 Git 忽略的文件。这段时间里你自己或其他程序的改动也会算在内。</small>
      </details>
      {turn.state === 'blocked' ? (
        <small>不能一键撤销：{turn.note}</small>
      ) : asking ? (
        <div className="turn-confirm" role="group" aria-label="确认撤销">
          <span>
            {undone
              ? '把这 ' + turn.count + ' 个文件恢复成这一轮改完的样子？'
              : '把这 ' + turn.count + ' 个文件退回到这一轮开始前？其他文件不动，之后可以恢复。'}
            {turn.native && !undone && ' 原会话里的 Codex 不会知道，继续前请告诉它。'}
          </span>
          <Button className="primary" disabled={busy || disabled} onClick={go}>
            {busy ? '正在处理…' : undone ? '确认恢复' : '确认撤销'}
          </Button>
          <Button disabled={busy} onClick={() => ask(false)}>
            取消
          </Button>
        </div>
      ) : (
        <Button
          icon={undone ? Redo2 : Undo2}
          className="turn-undo"
          disabled={disabled}
          title={disabled ? '请等当前回复完成' : undefined}
          onClick={() => ask(true)}
        >
          {undone ? '恢复这些改动' : '撤销这轮改动'}
        </Button>
      )}
    </div>
  )
}
