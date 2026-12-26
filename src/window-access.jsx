import React, { useEffect, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { api, Button } from './common'

const clients = { antigravity: 'Antigravity 原窗口', gemini: 'Gemini', grok: 'Grok Bot' }

export function WindowAccess({ openSettings }) {
  const [request, refresh] = useState(0)
  const [grants, setGrants] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    const update = (value) => {
      if (!controller.signal.aborted) setGrants(value)
    }
    api('windowPermissions', {}, controller.signal).then(update, () => update({}))
    return () => controller.abort()
  }, [request])
  const statuses = Object.keys(clients).map((key) => grants?.[key])
  const uniform = statuses.every((status) => status === statuses[0])
  const label = (status) => status == null ? '未能确认' : status ? '已允许' : '未允许'
  return (
    <section className="desktop-connection window-access" aria-label="辅助功能权限">
      <div className="row">
        <ShieldCheck size={18} />
        <b>辅助功能</b>
        <small role="status">{!grants ? '检测中…' : uniform ? label(statuses[0]) : '权限不一致'}</small>
        <Button icon={RefreshCw} disabled={!grants} onClick={() => {
          setGrants(null)
          refresh(request + 1)
        }}>重新检查</Button>
      </div>
      <small>不开启也能管理项目、查找历史、使用 CLI 直连。Codex 原会话走本地 App Server，需服务可用。Computer Use 另看执行端权限。</small>
      <small>控制 Antigravity 原窗口、Gemini 和 Grok Bot 需要授权。Antigravity 可选「独立续写」，原对话保持不变。</small>
      {grants && !uniform && Object.entries(clients).map(([key, name]) => (
        <div className="row" key={key}><span>{name}</span><small>{label(grants[key])}</small></div>
      ))}
      {grants && statuses.some((status) => status == null) && <small>部分组件没有返回状态，请重新检查或核对安装。</small>}
      {statuses.includes(false) && (
        <Button className="outline" onClick={openSettings}>打开辅助功能设置</Button>
      )}
    </section>
  )
}
