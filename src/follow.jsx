import React, { useEffect, useState } from 'react'
import { Pause, Play, RefreshCw } from 'lucide-react'
import { api, Button } from './common'

// This loop only reads the selected original. Normal state polling owns all
// message delivery, including user turns and final replies from the mirror.
export function useHistoryFollow(room) {
  const id =
    room?.followable &&
    !room.active &&
    !room.queue.length &&
    !Object.keys(room.sessions).length &&
    (room.messages.at(-1)?.seq || 0) === room.origin.through
      ? room.id
      : null
  const [paused, pause] = useState(() => new Set())
  const [snapshot, set] = useState(null)
  const [attempt, retry] = useState(0)
  const stopped = paused.has(id)
  function toggle() {
    const next = new Set(paused)
    if (stopped) next.delete(id)
    else next.add(id)
    pause(next)
  }
  useEffect(() => {
    if (!id || stopped) return
    let disposed = false,
      timer,
      request,
      version,
      failures = 0
    async function poll() {
      clearTimeout(timer)
      if (disposed || document.hidden || request) return
      request = new AbortController()
      let delay = 1800
      try {
        const result = await api('followHistory', { id, version }, request.signal)
        if (disposed) return
        if (!result.unchanged) {
          version = result.version
          // State may deliver the new final message just after its trace.
          // Keep the previous group mounted until its replacement is visible.
          set((old) => {
            const previous =
              old?.id === id && old.through !== result.through
                ? {
                    through: old.through,
                    activity: old.activity,
                    trailing: old.trailing,
                    version: old.version,
                  }
                : old?.id === id
                  ? old.previous
                  : null
            return { id, ...result, previous }
          })
        }
        failures = 0
        delay = result.pending ? 1400 : 2600
      } catch (err) {
        if (disposed || request.signal.aborted) return
        version = undefined
        set((old) => ({
          ...(old?.id === id ? old : {}),
          id,
          error: err.status === 409 ? err.message : '暂时无法读取原会话，正在重试',
        }))
        delay = Math.min(30000, 2500 * 2 ** failures++)
      } finally {
        request = null
        if (!disposed && !document.hidden) timer = setTimeout(poll, delay)
      }
    }
    function visibility() {
      if (document.hidden) {
        clearTimeout(timer)
        request?.abort()
      } else void poll()
    }
    void poll()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      disposed = true
      clearTimeout(timer)
      request?.abort()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [id, stopped, attempt])
  if (!id) return null
  const current = snapshot?.id === id ? snapshot : null
  const error = current?.error
  const title = stopped ? '恢复自动同步' : error ? '立即重试同步' : '暂停自动同步'
  const action = (
    <Button
      className="follow-status"
      title={title}
      icon={stopped ? Play : error ? RefreshCw : Pause}
      onClick={() => (error && !stopped ? retry((x) => x + 1) : toggle())}
    >
      {stopped ? '已暂停' : error ? '重试' : '自动同步'}
    </Button>
  )
  return {
    action,
    error: !stopped && error,
    current: current?.through > room.origin.through ? current.previous : current,
  }
}
