import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { check } from './store.mjs'

// Notifications and the login item belong to the Mac app, so its own signed
// binary makes them. Without the app (running from source) both are absent.
const exe = fileURLToPath(new URL('../../MacOS/OKHarness', import.meta.url))
export function macApp(path = exe) {
  if (process.platform !== 'darwin' || !existsSync(path)) return null
  const run = (args, input) =>
    new Promise((resolve) => {
      const child = execFile(path, args, { timeout: 15000, maxBuffer: 65536 }, (err, stdout) =>
        resolve(err ? 'error' : stdout.trim()),
      )
      child.stdin.on('error', () => {})
      child.stdin.end(input || '')
    })
  return {
    notify: (value) => run(['--notify'], JSON.stringify(value)),
    status: () => run(['--notify-status']),
    login: (action) => run(['--login', action]),
  }
}

const text = {
  approval: '等你审批，5 分钟内不处理会自动拒绝',
  review: '审查意见已经写好',
  reviewFailed: '审查未完成',
  done: '已回复',
  failed: '没有完成回复',
}
function describe(r, kind, name) {
  if (kind !== 'settled') return kind === 'done' ? name(r.members[0]) + ' ' + text.done : text[kind]
  if (r.reason === 'error') return '没有完成：' + String(r.error || '').slice(0, 80)
  if (r.reason === 'limit') return '会议已达轮次上限'
  if (!r.group) return (r.members.length === 1 ? name(r.members[0]) + ' ' : '') + text.done
  // A run that ended moments ago is what this notice is about.
  if (r.work?.ended && Date.now() - r.work.ended < 5000) {
    if (r.work.state !== 'done') return '团队执行中断'
    return { passed: '团队已完成，验收通过', failed: '验收没有通过，等你决定', unclear: '团队已完成，验收无法确认' }[
      r.work.verdict?.state
    ] || '团队已完成分工'
  }
  return Object.keys(r.groupIssues || {}).length ? '讨论结束，有成员没有完成' : '讨论已完成'
}

// Tell the user only about conversations that are not in front of them. A page
// reports itself while it is focused; the report expires if the page is gone.
export function notices(s, name, app = macApp(), { now = Date.now, fresh = 45000 } = {}) {
  const views = new Map()
  const enabled = () => s.get('notify') !== false
  function presence({ view, focused, id }) {
    check(typeof view === 'string' && /^[\w-]{8,64}$/.test(view))
    for (const [key, v] of views) if (now() - v.at > fresh) views.delete(key)
    if (focused === true && views.size < 32) views.set(view, { id, at: now() })
    else views.delete(view)
    return { ok: true }
  }
  const watching = (id) => [...views.values()].some((v) => v.id === id && now() - v.at < fresh)
  return {
    presence,
    enabled,
    available: !!app,
    app,
    // The title is the conversation's own name. Replies are never included.
    send(r, kind) {
      if (!app || !enabled() || !r) return
      const id = r.sideOf || r.id
      if (watching(id)) return
      const topic = r.sideOf ? '侧边聊天' : r.topic
      return app.notify({ id, title: String(topic).replace(/\s+/g, ' ').slice(0, 60), body: describe(r, kind, name) })
    },
  }
}
