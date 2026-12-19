import React, { useState, useEffect, useLayoutEffect, useImperativeHandle, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Check, ArrowUp, MessagesSquare, Plus, X } from 'lucide-react'
import { Button } from './common'
import { Dictation } from './composer'
import { validateDraft, wireQuotes } from './quotes'

// Keep offsets in rendered text so a Markdown re-render or a trip to a
// different room does not keep old DOM nodes or accidentally select more text.
function capture(scope) {
  const selected = window.getSelection()
  if (
    !selected?.rangeCount ||
    selected.isCollapsed ||
    !scope.contains(selected.anchorNode) ||
    !scope.contains(selected.focusNode)
  )
    return
  const range = selected.getRangeAt(0)
  const parts = []
  for (const el of scope.querySelectorAll('[data-quote-source]')) {
    if (!range.intersectsNode(el)) continue
    const inner = document.createRange()
    inner.selectNodeContents(el)
    if (el.contains(range.startContainer)) inner.setStart(range.startContainer, range.startOffset)
    if (el.contains(range.endContainer)) inner.setEnd(range.endContainer, range.endOffset)
    const value = inner.toString()
    if (!value.trim()) continue
    const before = document.createRange()
    before.selectNodeContents(el)
    before.setEnd(inner.startContainer, inner.startOffset)
    parts.push({ from: before.toString().length, source: el.dataset.quoteSource, value })
  }
  if (!parts.length) return
  const text = (parts.length === 1 ? selected.toString() : parts.map((p) => p.value).join('\n\n')).trim()
  if (!text) return
  const seq = (parts.length === 1 && Number(parts[0].source)) || undefined
  return { key: crypto.randomUUID(), text, seq, parts, comment: '' }
}
function locate(scope, part) {
  const block = scope.querySelector('[data-quote-source="' + CSS.escape(part.source) + '"]')
  if (!block) return
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  const to = part.from + part.value.length
  let at = 0,
    started = false
  for (let node; (node = walker.nextNode());) {
    const end = at + node.length
    if (!started && part.from < end) {
      range.setStart(node, part.from - at)
      started = true
    }
    if (started && to <= end) {
      range.setEnd(node, to - at)
      if (range.toString() === part.value) return range
      break
    }
    at = end
  }
}
const clamp = (n, low, high) => Math.min(Math.max(n, low), Math.max(low, high))
export function SelectionActions({
  scope,
  controller,
  quotes,
  updateQuotes,
  side,
  send,
  toast,
  canPost,
  canQuick,
  who,
  hidden,
}) {
  const [active, set] = useState(null)
  const [mode, show] = useState('menu')
  const [comment, write] = useState('')
  const [busy, lock] = useState(false)
  const menu = useRef(),
    input = useRef(),
    markers = useRef([])
  const editing = active && quotes.findIndex((q) => q.key === active.key)
  const quick = mode === 'reply'
  function dismiss() {
    set(null)
    show('menu')
    write('')
    const sel = window.getSelection()
    if (scope.current?.contains(sel?.anchorNode)) sel?.removeAllRanges()
  }
  const change = (q, next) => {
    set(q)
    show(next)
    write(q.comment || '')
  }
  useImperativeHandle(controller, () => ({
    edit: (q) => {
      change(q, 'comment')
      const range = q.parts?.[0] && locate(scope.current, q.parts[0])
      if (range) {
        const rect = range.getBoundingClientRect(),
          bounds = scope.current.getBoundingClientRect()
        if (rect.bottom < bounds.top + 80 || rect.top > bounds.bottom - 50)
          scope.current.scrollTop += rect.top - bounds.top - bounds.height / 2
      }
    },
  }))
  useEffect(() => {
    if (hidden) {
      set(null)
      return
    }
    let frame,
      drag = false
    const sync = () => {
      cancelAnimationFrame(frame)
      if (drag || busy) return
      frame = requestAnimationFrame(() => {
        if (!scope.current || document.querySelector('dialog[open]')) return
        if (
          active &&
          mode !== 'menu' &&
          (comment || document.activeElement === input.current || mode === 'comment')
        )
          return
        const q = capture(scope.current)
        if (!q) {
          if (mode === 'menu') set(null)
          return
        }
        if (
          active?.text === q.text &&
          active?.parts[0]?.from === q.parts[0]?.from &&
          active?.parts[0]?.source === q.parts[0]?.source
        )
          return
        change(q, canPost && canQuick && localStorage.selectionStyle === 'reply' ? 'reply' : 'menu')
      })
    }
    const start = (ev) => {
      if (ev.target.closest('.selection-float,.quote-pin')) return
      if (busy) return
      if (!comment.trim()) set(null)
      drag = ev.pointerType === 'mouse' && scope.current?.contains(ev.target)
    }
    const end = (ev) => {
      const was = drag
      drag = false
      if (was && !ev.target.closest('.selection-float,.quote-pin')) sync()
    }
    const escape = (ev) => {
      if (ev.key === 'Escape' && active && !busy && !ev.isComposing) {
        ev.preventDefault()
        dismiss()
      }
    }
    document.addEventListener('selectionchange', sync)
    document.addEventListener('pointerdown', start, true)
    document.addEventListener('pointerup', end, true)
    document.addEventListener('pointercancel', end, true)
    document.addEventListener('keydown', escape)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', sync)
      document.removeEventListener('pointerdown', start, true)
      document.removeEventListener('pointerup', end, true)
      document.removeEventListener('pointercancel', end, true)
      document.removeEventListener('keydown', escape)
    }
  }, [scope, active, mode, comment, busy, hidden, canPost, canQuick])
  useLayoutEffect(() => {
    if (!hidden && active && mode === 'comment') input.current?.focus({ preventScroll: true })
  }, [active, mode, hidden])
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(105, el.scrollHeight) + 'px'
  }, [comment, mode])
  const numbered = active && mode === 'comment' && editing === -1 ? [...quotes, active] : quotes
  useLayoutEffect(() => {
    const root = scope.current
    if (hidden || !root || (!active && !quotes.length)) return
    let frame = 0
    const update = () => {
      const bounds = root.getBoundingClientRect()
      const ranges = (q) => (q.parts || []).map((p) => locate(root, p)).filter(Boolean)
      const saved = quotes.filter((q) => q.key !== active?.key).flatMap(ranges)
      const current = active ? ranges(active) : []
      if (window.Highlight && CSS.highlights) {
        CSS.highlights.set('harness-draft', new Highlight(...saved))
        CSS.highlights.set('harness-selection', new Highlight(...current))
      }
      const visibleRect = (rs) =>
        rs
          .flatMap((r) => Array.from(r.getClientRects()))
          .filter(
            (box) =>
              box.width > 0 &&
              box.height > 0 &&
              box.top < bounds.bottom &&
              box.bottom > bounds.top &&
              box.left < bounds.right &&
              box.right > bounds.left,
          )
      const pins = []
      numbered.forEach((q, i) => {
        const node = markers.current[i]
        if (!node) return
        const rects = visibleRect(ranges(q))
        const first = rects[0]
        node.hidden = !first
        if (!first) return
        const edge = Math.max(
          ...rects.filter((b) => b.top < first.bottom - 2).map((b) => b.right),
          first.right,
        )
        let x = clamp(edge - 6, bounds.left + 2, bounds.right - 29)
        const y = clamp(first.top - 20, bounds.top + 1, bounds.bottom - 22)
        while (pins.some((p) => Math.abs(y - p.y) < 24 && Math.abs(x - p.x) < 24) && x > bounds.left + 32)
          x -= 24
        pins.push({ x, y })
        node.style.left = x + 'px'
        node.style.top = y + 'px'
      })
      const bar = menu.current
      if (!bar || !active) return
      const lines = visibleRect(current)
      const rect = lines[0],
        last = lines.at(-1)
      bar.style.visibility = !rect && mode === 'menu' ? 'hidden' : 'visible'
      const w = bar.offsetWidth,
        h = bar.offsetHeight
      const left = rect
        ? (Math.min(...lines.map((b) => b.left)) + Math.max(...lines.map((b) => b.right))) / 2
        : (bounds.left + bounds.right) / 2
      let top = rect ? rect.top - 12 - h : bounds.bottom - h - 14
      if (top < 6 && last) top = last.bottom + 12
      const maxY = (window.visualViewport?.height || innerHeight) - h - 9
      bar.style.top = clamp(top, 7, maxY) + 'px'
      const fits = bounds.width > w + 16
      bar.style.left =
        clamp(left - w / 2, fits ? bounds.left + 7 : 7, (fits ? bounds.right : innerWidth) - w - 7) + 'px'
    }
    const position = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    update()
    const observer = new ResizeObserver(position)
    observer.observe(root)
    observer.observe(root.firstElementChild)
    if (menu.current) observer.observe(menu.current)
    window.addEventListener('resize', position)
    window.visualViewport?.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
      CSS.highlights?.delete('harness-selection')
      CSS.highlights?.delete('harness-draft')
    }
  })
  async function commit() {
    if (!active || busy) return
    const q = { ...active, comment: quick ? '' : comment.trim() }
    const list = editing >= 0 ? quotes.map((o) => (o.key === q.key ? q : o)) : [...quotes, q]
    const error = validateDraft(quick ? [q] : list)
    if (error) return toast(error)
    if (quick) {
      if (!canQuick || !comment.trim()) return
      lock(true)
      try {
        await send(comment.trim(), { quotes: wireQuotes([q]) })
      } catch (e) {
        toast(e.message)
        return
      } finally {
        lock(false)
      }
    } else updateQuotes(() => list)
    dismiss()
    if (!quick)
      requestAnimationFrame(() =>
        document.querySelector('.center .box textarea')?.focus({ preventScroll: true }),
      )
  }
  const askSide = () => {
    const error = validateDraft([active])
    if (error) return toast(error)
    if (side(active, quick ? comment : '') !== false) dismiss()
  }
  if (hidden) return null
  return createPortal(
    <>
      {numbered.map((q, i) => (
        <button
          type="button"
          key={q.key}
          className="quote-pin"
          aria-label={'引用标记 ' + (i + 1)}
          onMouseDown={(ev) => ev.preventDefault()}
          ref={(el) => {
            markers.current[i] = el
          }}
          onClick={() => {
            if (active?.key === q.key) input.current?.focus()
            else controller.current?.edit(q)
          }}
        >
          {i + 1}
        </button>
      ))}
      {active && (
        <div
          ref={menu}
          className={'selection-float ' + mode}
          role={mode === 'menu' ? 'toolbar' : 'dialog'}
          aria-label="选中文本"
          onMouseDown={(ev) => {
            if (ev.target.closest('button')) ev.preventDefault()
          }}
        >
          {mode === 'menu' ? (
            <>
              {canPost && <Button onClick={() => show('comment')}>添加到对话</Button>}
              <Button onClick={askSide}>在侧边聊天中提问</Button>
            </>
          ) : (
            <>
              <div className="pick-text">
                <span title={active.text}>{active.text}</span>
                <Button icon={X} title={quick ? '取消回复' : '取消评论'} onClick={dismiss} disabled={busy} />
              </div>
              <div className="pick-input">
                <textarea
                  rows={1}
                  ref={input}
                  value={comment}
                  readOnly={busy}
                  aria-label={quick ? '快捷回复' : '引用评论'}
                  placeholder={quick ? '回复 ' + who : '添加可选评论…'}
                  maxLength={4000}
                  onChange={(ev) => write(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (
                      ev.key === 'Enter' &&
                      !ev.shiftKey &&
                      !ev.nativeEvent.isComposing &&
                      ev.keyCode !== 229
                    ) {
                      ev.preventDefault()
                      commit()
                    }
                  }}
                />
                {quick && (
                  <>
                    <Button icon={Plus} title="添加到对话" onClick={() => show('comment')} disabled={busy} />
                    <Button
                      icon={MessagesSquare}
                      title="在侧边聊天中提问"
                      onClick={askSide}
                      disabled={busy}
                    />
                  </>
                )}
                <Dictation text={comment} change={write} toast={toast} disabled={busy} />
                <Button
                  className="confirm-quote"
                  icon={quick ? ArrowUp : Check}
                  title={quick ? '发送快捷回复' : '确认添加'}
                  onClick={commit}
                  disabled={busy || (quick && (!comment.trim() || !canQuick))}
                />
              </div>
            </>
          )}
        </div>
      )}
    </>,
    document.body,
  )
}
