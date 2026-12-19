import React from 'react'
import { X } from 'lucide-react'
import { Button, Rich } from './common'

export const wireQuotes = (list) => list.map(({ text, comment, seq }) => ({ text, comment, seq }))
export function validateDraft(list) {
  if (list.length > 6) return '每条消息最多引用 6 处'
  if (list.reduce((n, q) => n + q.text.length + (q.comment?.length || 0), 0) > 12000)
    return '引用和评论合计不能超过 12000 字，请缩小选区'
}
export const quoteLabel = (quote) => (quote.comment ? quote.text + '\n' + quote.comment : quote.text)
export function DraftQuotes({ quotes, edit, remove, disabled }) {
  if (!quotes?.length) return null
  return (
    <div className="draft-quotes" role="list" aria-label="待发送引用">
      {quotes.map((q, i) => (
        <div role="listitem" key={q.key}>
          <span className="quote-number">{i + 1}</span>
          {edit ? (
            <Button
              title={'编辑引用 ' + (i + 1)}
              className="quote-preview"
              onClick={() => edit(q)}
              disabled={disabled}
            >
              <span className="cut" title={q.text}>
                {q.text}
              </span>
              {q.comment && (
                <b className="cut" title={q.comment}>
                  {q.comment}
                </b>
              )}
            </Button>
          ) : (
            <span className="quote-preview">
              <span className="cut" title={q.text}>
                {q.text}
              </span>
            </span>
          )}
          <Button title={'移除引用 ' + (i + 1)} icon={X} disabled={disabled} onClick={() => remove(q)} />
        </div>
      ))}
    </div>
  )
}
export function Quoted({ quotes, jump }) {
  return quotes?.map((q, i) => (
    <div className="quoted" key={i}>
      <div className="quoted-fragment">
        <span className="quote-number">{i + 1}</span>
        {q.text.length > 175 || q.text.split('\n').length > 3 ? (
          <details>
            <summary>{q.text.slice(0, 98)}…</summary>
            <span>{q.text}</span>
          </details>
        ) : (
          <span>{q.text}</span>
        )}
        {jump && q.seq && (
          <Button title={'查看引用原文 ' + (i + 1)} onClick={() => jump(q.seq)}>
            原文
          </Button>
        )}
      </div>
      {q.comment && <Rich body={q.comment} />}
    </div>
  ))
}
