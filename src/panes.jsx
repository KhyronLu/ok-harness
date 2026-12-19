import React, { useState, useLayoutEffect, useRef } from 'react'
// Widths belong to the current UI. A small screen must not overwrite the
// preferred widths of a desktop browser or another tab.
export function Divider({ pane = 'nav' }) {
  const left = pane === 'nav'
  const handle = useRef()
  const dragging = useRef()
  const key = 'pane:' + pane
  const [limits, setLimits] = useState([0, 0, 0])
  const label = { nav: '项目栏', details: '详情栏', chat: '侧边聊天', browser: '浏览器' }[pane]
  const resize = (value, save = false) => {
    const bar = handle.current
    if (!bar) return
    const el = bar.parentElement
    const app = el.parentElement
    const other = app.querySelector(left ? 'aside' : 'nav')
    const available =
      app.clientWidth - (other && getComputedStyle(other).position !== 'fixed' ? other.offsetWidth : 0)
    const min = left ? 208 : pane === 'details' ? 264 : 308
    const max = Math.max(min, Math.min(left ? 560 : pane === 'details' ? 620 : 1150, available - 438))
    if (!value) {
      el.style.removeProperty('--resized')
      if (save) localStorage.removeItem(key)
    } else {
      const width = Math.max(min, Math.min(max, Math.round(value)))
      el.style.setProperty('--resized', width + 'px')
      if (save) localStorage.setItem(key, String(width))
    }
    const now = el.offsetWidth
    setLimits((old) => (old[0] === min && old[1] === max && old[2] === now ? old : [min, max, now]))
  }
  useLayoutEffect(() => {
    const el = handle.current.parentElement
    const recalc = () => {
      if (!dragging.current) resize(Number(localStorage.getItem(key)))
    }
    const observer = new ResizeObserver(recalc)
    observer.observe(el.parentElement)
    const other = el.parentElement.querySelector(left ? 'aside' : 'nav')
    if (other) observer.observe(other)
    const change = new MutationObserver(() => {
      observer.disconnect()
      observer.observe(el.parentElement)
      const other = el.parentElement.querySelector(left ? 'aside' : 'nav')
      if (other) observer.observe(other)
      recalc()
    })
    change.observe(el.parentElement, { childList: true })
    recalc()
    return () => {
      observer.disconnect()
      change.disconnect()
      if (dragging.current) document.body.classList.remove('resizing')
    }
  }, [key])
  const stop = (event) => {
    if (!dragging.current) return
    dragging.current = null
    document.body.classList.remove('resizing')
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    resize(handle.current.parentElement.offsetWidth, true)
  }
  return (
    <div
      ref={handle}
      role="separator"
      aria-label={'调整' + label + '宽度'}
      aria-orientation="vertical"
      aria-valuemin={limits[0]}
      aria-valuemax={limits[1]}
      aria-valuenow={limits[2]}
      title={'拖动调整' + label + '宽度，双击复位'}
      className="divider"
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        dragging.current = { origin: event.clientX, width: event.currentTarget.parentElement.offsetWidth }
        event.currentTarget.setPointerCapture(event.pointerId)
        document.body.classList.add('resizing')
      }}
      onPointerMove={(event) => {
        if (dragging.current && event.currentTarget.hasPointerCapture(event.pointerId))
          resize(dragging.current.width + (event.clientX - dragging.current.origin) * (left ? 1 : -1))
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => resize(0, true)}
      onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return
        event.preventDefault()
        const delta = (left ? 1 : -1) * (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 40 : 12)
        resize(
          event.key === 'Home'
            ? limits[0]
            : event.key === 'End'
              ? limits[1]
              : event.key === 'Enter'
                ? 0
                : limits[2] + delta,
          true,
        )
      }}
    />
  )
}
