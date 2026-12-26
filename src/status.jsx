import React, { useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, Download, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { version } from '../package.json'
import { api, Avatar, Button } from './common'
import { Menu } from './choices'
import { flushDrafts } from './drafts'

const inApp = !!window.webkit?.messageHandlers?.okhPreview
const reopen = inApp ? '按 ⌘R 重新连接' : '请重新打开 OK Harness'

// After the service was replaced, an open page loads the matching version. It
// does so once per version, so a mismatch can never reload the page forever.
export function useMatchingPage(data) {
  // Restoring a backup replaces everything this page has loaded.
  const stamp = useRef()
  useEffect(() => {
    if (!data) return
    if (stamp.current === undefined) stamp.current = data.stamp || ''
    else if (stamp.current !== (data.stamp || '')) {
      flushDrafts()
      location.reload()
    }
  }, [data?.stamp, !data])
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
export function ServiceNotice({ data, offline, trouble, idle }) {
  const long = useLongOutage(offline)
  // Services up to 0.8.1 do not report their version.
  const old = data.local && (data.updateWaiting || !data.version)
  const text = long
    ? '后台服务还没有恢复，' + reopen + '。没发出的文字已经保存在本机。'
    : trouble
      ? trouble
      : old
        ? '新版本已经装好，后台还在用旧版处理任务。任务完成后，' + reopen + '，就会换成新版。'
        : (idle && data.backupIssue) || ''
  if (!text) return null
  const Icon = old && !long && !trouble ? RefreshCw : TriangleAlert
  return (
    <div className="service-notice" role="status">
      <Icon size={15} />
      <span>{text}</span>
    </div>
  )
}
// After a failed answer: let another member take the same question.
export function HandOver({ r, providers, act }) {
  const [anchor, set] = useState(null)
  const others = providers.filter((a) => a.id !== r.members[0])
  if (r.reason !== 'error' || r.checkingDesktop || !others.length) return null
  // Trying again cannot help while the account or the CLI is the problem.
  const urgent = ['limit', 'access', 'missing'].includes(r.errorKind)
  return (
    <>
      <Button
        className={'hand-over' + (urgent ? ' primary' : '')}
        icon={ArrowRightLeft}
        aria-expanded={!!anchor}
        onClick={(ev) => set(anchor ? null : ev.currentTarget)}
      >
        换人接着做
      </Button>
      {anchor && (
        <Menu anchor={anchor} label="换人接着做" close={() => set(null)}>
          <div className="cap">把没答完的要求交给</div>
          {others.map((a) => (
            <Button
              key={a.id}
              className="choice"
              onClick={() => {
                set(null)
                act('handoff', { member: a.id, from: r.members[0], resend: true })
              }}
            >
              <Avatar id={a.id} />
              {a.name}
            </Button>
          ))}
          <p>会带上这条对话的可用历史，使用新成员的额度。改文件的权限不会带过去，需要时再重新打开。</p>
        </Menu>
      )}
    </>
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
