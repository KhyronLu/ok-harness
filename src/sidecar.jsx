import React, { useEffect, useState } from 'react'
import { Plug, RefreshCw } from 'lucide-react'
import { Button } from './common'

function label(status) {
  if (!status) return '状态未知'
  if (status.conflict) return '配置冲突'
  if (status.stale) return '路径已变更'
  if (status.ready) return '已连接'
  return status.installed ? '已准备，未连接' : '未安装'
}

export function Sidecar({ run }) {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState('status')
  const [error, setError] = useState('')
  const [removing, confirm] = useState(false)
  async function update(action) {
    setBusy(action)
    setError('')
    confirm(false)
    try {
      setStatus(await run('agySidecar', { action }))
    } catch (err) {
      setStatus(null)
      setError(err.message)
    } finally {
      setBusy('')
    }
  }
  // run refreshes the parent state and gets a new identity on each render.
  useEffect(() => void update('status'), [])
  return (
    <section className="desktop-connection sidecar-settings" aria-label="Antigravity Sidecar" aria-busy={!!busy}>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Plug size={18} />
        <b>Antigravity Sidecar</b>
        <small role="status">{busy ? (busy === 'status' ? '检查中…' : '处理中…') : label(status)}</small>
        <Button icon={RefreshCw} style={{ marginLeft: 'auto' }} disabled={!!busy} onClick={() => update('status')}>
          检查连接
        </Button>
      </div>
      <small>无需辅助功能。选中桌面原会话的 Sidecar 后才会经它发送文字。原会话可按已有权限调用工具。切换模型、停止任务和审批请在原客户端操作。</small>
      <small>命令行参数和 Antigravity 日志可能显示正文，请勿发送机密信息。</small>
      {error && <small className="task-error" role="alert">{error}</small>}
      {status?.conflict ? (
        <small role="alert">已有其他同名配置，Harness 不会覆盖或移除它。</small>
      ) : status && (
        <>
          {!status.installed && <small>默认不安装。准备配置后，在 Antigravity 的「自动化」中启用 OK Harness。启用时会创建专属项目。</small>}
          {status.installed && !status.stale && !status.ready && (
            <small>在 Antigravity 的「自动化」中启用 OK Harness，再点「检查连接」。首次启用会创建专属项目。</small>
          )}
          {status.stale && <small>请先在 Antigravity 的「自动化」中暂停 OK Harness，检查连接后更新配置，再重新启用。</small>}
          {status.installed && <small>在「自动化」中暂停 OK Harness 后可移除配置。Google 可能保留项目和运行记录。</small>}
          {!status.ready && (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {!removing && (!status.installed || status.stale) && (
                <Button className="outline" disabled={!!busy} onClick={() => update('prepare')}>
                  {status.installed ? '更新配置' : '准备配置'}
                </Button>
              )}
              {status.installed && (removing ? (
                <>
                  <Button disabled={!!busy} onClick={() => confirm(false)}>保留配置</Button>
                  <Button className="primary" disabled={!!busy} onClick={() => update('remove')}>确认移除配置</Button>
                </>
              ) : (
                <Button disabled={!!busy} onClick={() => confirm(true)}>移除配置</Button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
