import React, { useEffect, useState } from 'react'
import { Download, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { version } from '../package.json'
import { api, Button } from './common'
import { flushDrafts } from './drafts'

const inApp = !!window.webkit?.messageHandlers?.okhPreview
const reopen = inApp ? '按 ⌘R 重新连接' : '请重新打开 OK Harness'

// After the service was replaced, an open page loads the matching version. It
// does so once per version, so a mismatch can never reload the page forever.
export function useMatchingPage(data) {
  useEffect(() => {
    if (!data?.version || data.version === version || sessionStorage.reloadedFor === data.version) return
    sessionStorage.reloadedFor = data.version
    flushDrafts()
    location.reload()
  }, [data?.version])
}
function useLongOutage(offline) {
  const [long, set] = useState(false)
  useEffect(() => {
    set(false)
    if (!offline) return
    const timer = setTimeout(() => set(true), 15000)
    return () => clearTimeout(timer)
  }, [offline])
  return long
}
// Trouble the user should know about, above the conversation.
export function ServiceNotice({ data, offline, trouble }) {
  const long = useLongOutage(offline)
  // Services up to 0.8.1 do not report their version.
  const old = data.local && (data.updateWaiting || !data.version)
  const text = long
    ? '后台服务还没有恢复，' + reopen + '。没发出的文字已经保存在本机。'
    : trouble
      ? trouble
      : old
        ? '新版本已经装好，后台还在用旧版处理任务。任务完成后，' + reopen + '，就会换成新版。'
        : ''
  if (!text) return null
  const Icon = old && !long && !trouble ? RefreshCw : TriangleAlert
  return (
    <div className="service-notice" role="status">
      <Icon size={15} />
      <span>{text}</span>
    </div>
  )
}
export function NewVersion({ release, act }) {
  if (!release) return null
  return (
    <div className="new-version" role="status">
      <Download size={15} />
      <span>
        新版本 {release.version}
        <a href={release.url} target="_blank" rel="noreferrer">
          查看更新和下载
        </a>
      </span>
      <Button icon={X} title="这一版不再提醒" onClick={() => act('release', { skip: release.version })} />
    </div>
  )
}
export function UpdateSettings() {
  const [v, set] = useState(null)
  const [busy, lock] = useState(false)
  const load = async (change = {}) => {
    lock(true)
    try {
      set(await api('release', change))
    } catch (err) {
      set((old) => old && { ...old, failed: true })
    } finally {
      lock(false)
    }
  }
  useEffect(() => void load(), [])
  if (!v) return null
  return (
    <div className="desktop-connection update-settings">
      <label className="check">
        <input
          type="checkbox"
          checked={v.enabled}
          disabled={busy}
          onChange={(ev) => load({ enabled: ev.target.checked })}
        />
        <b>有新版本时提醒我</b>
        <small>每天向 GitHub 查询一次版本号，不发送本机信息，也不会自动下载。</small>
      </label>
      <div className="row">
        <Button disabled={busy} icon={RefreshCw} onClick={() => load({ check: true })}>
          {busy ? '正在检查…' : '现在检查'}
        </Button>
        <small role="status">
          当前 {v.current}。
          {v.failed ? (
            '没有连上 GitHub，请稍后再试。'
          ) : v.latest ? (
            <a href={v.latest.url} target="_blank" rel="noreferrer">
              可以更新到 {v.latest.version}
            </a>
          ) : v.checked ? (
            '已是最新版本。'
          ) : (
            '还没有检查过。'
          )}
        </small>
      </div>
    </div>
  )
}
