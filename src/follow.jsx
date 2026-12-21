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
    (room.messages.at(-1)?.seq || 0) === room.origin.through
      ? room.id
      : null
  const [paused, pause] = useState(() => new Set())
  const [snapshot, set] = useState(null)
  const [attempt, retry] = useState(0)
  const stopped = paused.has(id)
  const direct = room?.continuation?.channel === 'appServer'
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
        delay = direct ? (result.pending ? 450 : 1300) : result.pending ? 1400 : 2600
      } catch (err) {
        if (disposed || request.signal.aborted) return
        version = undefined
        const conflict = err.status === 409 && err.message.includes('原记录出现分歧')
        const blocked = conflict || [400, 403, 404].includes(err.status)
        if (blocked) delay = null
        set((old) => ({
          ...(old?.id === id ? old : {}),
          id,
          conflict,
          error: conflict
            ? '原端历史已变化，本地消息已保留'
            : blocked || err.status === 409
              ? err.message
              : '暂时无法读取原会话，正在自动重连',
        }))
        if (!blocked) delay = Math.min(30000, 2500 * 2 ** failures++)
      } finally {
        request = null
        if (!disposed && !document.hidden && delay != null) timer = setTimeout(poll, delay)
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
  }, [id, stopped, attempt, direct])
  if (!id) return null
  const current = snapshot?.id === id ? snapshot : null
  const error = current?.error
  const title = stopped ? '恢复自动同步' : error ? '重新检查原会话，不会重发消息' : '暂停自动同步'
  const action = (
    <Button
      className="follow-status"
      title={title}
      icon={stopped ? Play : error ? RefreshCw : Pause}
      onClick={() => (error && !stopped ? retry((x) => x + 1) : toggle())}
    >
      {stopped ? '已暂停' : error ? '重新检查' : '自动同步'}
    </Button>
  )
  return {
    action,
    conflict: !stopped && current?.conflict,
    error: !stopped && error,
    current: current?.through > room.origin.through ? current.previous : current,
  }
}

// Local delivery is explicit. Pausing the live view does not change the
// destination of an unsent draft.
export function Continuation({ room, label, follow, act, toast, settings, canInspect, status }) {
  const { origin, continuation: info } = room
  const source = origin.source
  const original = info?.mode === 'original'
  const direct = info?.channel === 'appServer'
  const window = info?.channel === 'window'
  const target = { id: room.id, through: origin.through, expectedMember: room.members[0] }
  const open = () =>
    act('importHistory', { project: room.project, source, thread: origin.id, archived: origin.archived })
  let hint
  if (!info) hint = '请在本机管理续写方式'
  else if (original && window && status?.checking) hint = '正在检查原窗口，不会发送消息'
  else if (original && (window || direct) && status?.message) hint = status.message
  else if (info.busy) hint = '正在提交原会话，请勿重复发送'
  else if (info.detached) hint = '独立续写 · 原会话已保留'
  else if (origin.archived) hint = '归档记录 · 仅可独立续写'
  else if (source === 'workbuddy') hint = '仅支持导入 · 选择成员后独立续写'
  else if (!original)
    hint = room.members[0] === 'claude-history' ? '请在下方选择接续成员' : '发送后独立保存，原会话不变'
  else if (info.needsCode) hint = '启用 Claude Code 后可发回原会话'
  else if (direct && follow?.current?.pending) hint = info.canInterrupt ? '正在回复' : '原会话正在其他客户端运行，请稍后发送'
  else if (direct) hint = info.choice ? '本地服务直连 · 下条消息使用所选模型和强度' : '本地服务直连 · 跟随原端模型'
  else if (window && info.choice) hint = '发送时在原窗口切换并核对模型'
  else if (window) hint = '发到原窗口 · 请保持此对话可见'
  else hint = (source === 'claude' ? 'Claude Code' : 'CLI') + ' 接续 · 请勿同时在原端输入'
  return (
    <div className="origin row continuation">
      {info?.available && (
        <div role="group" aria-label="续写方式" className="continuation-options">
          {['original', 'independent'].map((mode) => (
            <button
              type="button"
              key={mode}
              disabled={info.busy || !!room.active || !!room.queue.length}
              aria-pressed={mode === info.mode}
              onClick={() => mode !== info.mode && act('continuation', { ...target, mode })}
            >
              {mode === 'original' ? '原会话' : '独立续写'}
            </button>
          ))}
        </div>
      )}
      <small role="status" className={original && (window || direct) && status?.code ? 'window-warning' : undefined}>
        {label} · {(original && follow?.error) || hint}
        {origin.limited ? ' · 仅显示最近记录' : ''}
      </small>
      {original && window && canInspect && status?.code === 'access' && (
        <Button onClick={() => act('windowAccess')}>打开辅助功能设置</Button>
      )}
      {original && window && canInspect && (
        <Button disabled={info.busy || !!status?.checking} aria-label="检查原窗口"
          title="只检查原会话和输入框，不切换窗口、修改模型或发送消息"
          onClick={() => act('original', { ...target, command: 'inspectWindow' })}>
          检查原窗口
        </Button>
      )}
      {original && info.needsCode && <Button onClick={settings}>成员与连接</Button>}
      {original && window && info.choice && (
        <Button disabled={info.busy} aria-label="应用到原窗口" title="只切换模型与推理强度，不发送消息"
          onClick={async () => {
            const result = await act('original', { ...target, command: 'applyModel' })
            if (result?.outcome === 'ready') toast('原窗口已确认模型与推理强度')
          }}>
          应用到原窗口
        </Button>
      )}
      {original && info.choice && (
        <Button disabled={info.busy} onClick={() => act('continuation', { ...target, mode: 'original', inherit: true })}>
          跟随原端模型
        </Button>
      )}
      {original && follow?.conflict && (
        <Button
          disabled={info.busy}
          title="当前会话和草稿留在本地副本，另开最新的原会话"
          onClick={() => act('importHistory', {
            project: room.project, source, thread: origin.id, preserve: room.id, through: origin.through,
          })}
        >
          保留副本并重新同步
        </Button>
      )}
      {info?.detached && <Button onClick={open}>打开原会话</Button>}
      {follow?.action}
      {original && (window || info.canInterrupt) && follow?.current?.pending && (
        <Button
          disabled={info.busy}
          onClick={async () => {
            const result = await act('original', { ...target, command: 'stop' })
            if (result) toast('已请求停止原任务')
          }}
        >
          停止原任务
        </Button>
      )}
      {!follow &&
        info &&
        !info.detached &&
        !room.active &&
        (room.messages.at(-1)?.seq || 0) === origin.through && (
          <Button
            title={'同步 ' + label + ' 原会话'}
            icon={RefreshCw}
            onClick={async () => {
              const v = await act('syncHistory')
              if (v) toast(v.added ? '已同步 ' + v.added + ' 条消息' : '已是最新记录')
            }}
          >
            同步
          </Button>
        )}
    </div>
  )
}
