import React, { useRef, useState } from 'react'
import { api } from './common'

export const canStart = (a) => a.client || (!a.disabled && !a.linkedChat)

export function Connection({ agent, client, setClient, pending, data }) {
  if (agent.client)
    return (
      <>
        <select
          aria-label="新对话打开方式"
          disabled={!!pending || agent.clientOnly}
          value={client ? 'client' : 'local'}
          onChange={(e) => setClient(e.target.value === 'client')}
        >
          {!agent.clientOnly && <option value="local">在 Harness 中对话 · 直连</option>}
          <option value="client">
            在 {agent.name} 客户端新建{agent.shared ? '' : data.macWindowChecks ? ' · 需要辅助功能' : ' · 原窗口'}
          </option>
        </select>
        {client && agent.shared && !pending && (
          <small>{!data.checking && agent.observed ? '未获取模型，请检查 Codex 本地服务' : '使用 Codex 项目默认权限'}</small>
        )}
        {pending && <small role="status">{pending}</small>}
      </>
    )
  return <small>在 Harness 中对话 · 直连</small>
}

// Never automatically resubmit after a slow or lost client acknowledgement.
// Only the intent hash and operation key survive reloads, never prompt text.
export function useClientStart() {
  const [pending, status] = useState('')
  const lock = useRef(false)
  async function start(request) {
    if (lock.current) throw Error('正在等待客户端确认')
    lock.current = true
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(request))
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const slot = 'client-new:' + hash.join('-')
      const prior = localStorage.getItem(slot)
      const key = prior || crypto.randomUUID()
      localStorage.setItem(slot, key)
      status('正在连接客户端…')
      let result
      try {
        result = await api('desktopNew', { ...request, key, checkOnly: !!prior })
      } catch (err) {
        if (err.status === 422 || err.status === 400 || err.status === 403) localStorage.removeItem(slot)
        throw err
      }
      if (prior && result.canSubmitDraft) {
        const proceed = await new Promise((resolve) => {
          const timeout = setTimeout(() => resolve(false), 45000)
          const answer = (yes) => {
            clearTimeout(timeout)
            resolve(yes)
          }
          status(
            <>
              未收到回执。确认原端仍有同文草稿且未发出？
              <button type="button" onClick={() => answer(true)}>
                仅提交原端同文草稿
              </button>
              <button type="button" onClick={() => answer(false)}>
                只检查回执
              </button>
            </>,
          )
        })
        status('正在核对客户端…')
        if (proceed) result = await api('desktopNew', { ...request, key, checkOnly: true, draftOnly: true })
      }
      for (let attempt = 0; result.waiting && attempt < 18; attempt++) {
        status(result.review ? '请在客户端核对项目并发送，正在等候回读…' : '等待客户端写入会话…')
        await new Promise((ok) => setTimeout(ok, 1200))
        result = await api('desktopNew', { ...request, key, checkOnly: true })
      }
      if (!result.id) throw Error('尚未读到新会话，草稿已保留。再次点击会先检查回执，不会自动重发。')
      localStorage.removeItem(slot)
      return result
    } finally {
      status('')
      lock.current = false
    }
  }
  return { pending, start }
}
