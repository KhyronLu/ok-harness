import React, { useEffect, useState } from 'react'
import { api, Button, Clipboard } from './common'

const kinds = {
  limit: '额度', access: '登录或权限', context: '上下文', timeout: '超时', network: '网络', service: '服务端',
  missing: '未安装', exited: '进程退出', model: '模型', crash: '后台服务', app: '本机检查', other: '其他',
}
const when = (at) =>
  new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

// Settings that belong to this Mac, and the local record of failed replies.
export function SystemSettings() {
  const [v, set] = useState(null)
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const load = async (change = {}) => {
    lock(true)
    fail('')
    try {
      set(await api('system', change))
    } catch (err) {
      fail(err.message)
    } finally {
      lock(false)
    }
  }
  useEffect(() => void load(), [])
  if (!v) return error ? <p role="alert">{error}</p> : null
  return (
    <div className="desktop-connection system-settings">
      {v.app && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={v.notify}
              disabled={busy}
              onChange={(ev) => load({ notify: ev.target.checked })}
            />
            <b>做完或等我审批时通知我</b>
            <small>
              {v.notify && v.permission === 'denied'
                ? '系统没有允许通知。请在「系统设置 → 通知 → OK Harness」里打开。'
                : v.notify && v.permission === 'ask'
                  ? '重新打开 App 时，macOS 会询问是否允许通知。'
                  : '正在看的对话不会弹通知。通知里只有对话名称和状态，没有回复内容。'}
            </small>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={['enabled', 'approval'].includes(v.login)}
              disabled={busy}
              onChange={(ev) => load({ login: ev.target.checked ? 'on' : 'off' })}
            />
            <b>登录 Mac 后在后台启动</b>
            <small>
              {v.login === 'approval'
                ? '还差一步：在「系统设置 → 通用 → 登录项」里允许 OK Harness。'
                : v.login === 'error'
                  ? '系统没有接受这项设置。请确认 App 已放进「应用程序」再试。'
                  : '不打开窗口，只启动本机服务，这样自动化和手机连接在重启后也能用。'}
            </small>
          </label>
        </>
      )}
      <details>
        <summary>失败记录 · {v.failures.length}</summary>
        {v.failures.length ? (
          <>
            <ul className="failures">
              {v.failures.map((f, i) => (
                <li key={f.at + '-' + i}>
                  <b>
                    {when(f.at)} · {f.name || 'OK Harness'} · {kinds[f.kind] || kinds.other}
                  </b>
                  <small>{f.message}</small>
                  {f.detail && f.detail !== f.message && <small>原始信息：{f.detail}</small>}
                </li>
              ))}
            </ul>
            <div className="row">
              <Clipboard
                body={v.failures
                  .map((f) => [new Date(f.at).toISOString(), f.member, f.model, f.phase, f.kind, f.detail].join(' | '))
                  .join('\n')}
              />
              <Button disabled={busy} onClick={() => load({ clearFailures: true })}>
                清空记录
              </Button>
            </div>
          </>
        ) : (
          <small>最近没有失败的回复。</small>
        )}
        <small>只存在本机，保留最近 50 条，已隐去邮箱、密钥和用户目录，不含对话内容。</small>
      </details>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
