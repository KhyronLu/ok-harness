// A desktop draft stays bound to the client that created it. Read the native
// index for a receipt, never synthesize a second chat or resubmit a prompt.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { check, hash, line } from './store.mjs'
import { identity, importHistory, verifyProject } from './projects.mjs'
import { bridge } from './phone-bridge.mjs'
import { recentCodex } from './codex-desktop.mjs'
import { readCodexDesktop } from './codex-history.mjs'
import { recentAntigravity, readDesktop } from './desktop-history.mjs'
import { windowsClients } from './windows-client.mjs'
import { windows, samePath } from './windows.mjs'

const paths = {
  codex: ['/Applications/ChatGPT.app', '/Applications/Codex.app'],
  antigravity: ['/Applications/Antigravity.app'],
}
export const installedClients = () => windows ? windowsClients() :
  Object.keys(paths).filter((id) => paths[id].some((p) => existsSync(p + '/Contents/Info.plist')))

// With only the desktop app installed, offer settings actually seen in
// imported desktop conversations. These never enable CLI or group dispatch.
export function observedModels(rooms, source, windowChoices = windows) {
  const found = new Map()
  for (const { origin } of rooms) {
    if (origin?.source !== source || origin.client === 'cli') continue
    const { model, effort } = origin
    if (!/^(gpt|gemini)-[a-z0-9.-]{1,72}$/i.test(model)) continue
    if (!found.has(model)) found.set(model, { id: model, label: model, efforts: [] })
    const entry = found.get(model)
    if (
      /^(none|low|medium|high|xhigh|max|ultra|persistent)$/.test(effort) &&
      !entry.efforts.some((o) => o.value === effort)
    )
      entry.efforts.push({ value: effort, label: effort })
  }
  // History lists only previously selected levels. The window must confirm
  // every other requested level before sending. Do not offer these to a CLI.
  if (windowChoices) for (const model of found.values()) {
    const levels = new Set(model.efforts.map((o) => o.value))
    model.windowEfforts = [...new Set(['low', 'medium', 'high', ...levels])].map((value) => ({
      value, label: value, unverified: !levels.has(value),
    }))
  }
  return [...found.values()]
}

async function recent(source, since) {
  if (source === 'antigravity') return recentAntigravity(since)
  return recentCodex(since)
}
async function read(p, source, thread) {
  return source === 'codex' ? readCodexDesktop(p, thread) : readDesktop(source, p, thread)
}

export function desktopNew(s, engine, clients, { control = bridge, list = recent, history = read, shared } = {}) {
  return async (a) => {
    const { source, project: projectId, key } = a
    check(clients.includes(source) && Object.hasOwn(paths, source) && /^[\da-f-]{36}$/i.test(key))
    check(!a.files?.length && !a.access && !a.quotes?.length, '客户端新对话暂只支持文字，请在原窗口添加附件')
    const body = line(a.body, 24000)
    check(!a.effort || a.model, '请先选择模型')
    const project = projectId && engine.project(projectId)
    check(!projectId || (project?.path && !projectId.startsWith('unbound:')), '项目已变化，请重新选择')
    const folder = project ? await verifyProject(s, project) : ''
    const direct = source === 'codex' && shared
    const receipt = 'client-new:' + hash(key)
    const intent = hash(JSON.stringify([source, folder, body, a.model, a.effort]))
    let state = s.get(receipt)
    if (state) {
      check(state.intent === intent, '新建内容已变化，请核对原窗口', 409)
      if (state.id) return { id: state.id }
    } else {
      check(!a.checkOnly && !a.draftOnly, '未开始发送，请检查原端后再试', 422)
      let choice
      if (a.model) {
        const model = engine.select([source], { [source]: a.model }, true)[source]
        choice = { model, effort: engine.reasoning(source, model, a.effort, true) }
      }
      const since = Math.floor(Date.now() / 1000) * 1000
      const before = direct ? [] : await list(source, since).catch(() => null)
      check(before, '无法读取客户端历史，请检查登录与安装，尚未发送', 422)
      check(!s.get(receipt), '正在等待客户端确认，请勿重复发送', 409)
      state = { intent, since, exclude: before.map((item) => item.id), sending: true, choice }
      s.set(receipt, state)
      let result
      try {
        if (direct) {
          // A projectless turn must never inherit the daemon's working directory.
          const cwd = folder || await mkdtemp(join(await realpath(s.folder), 'unbound-'))
          try {
            result = (await shared.submit({
              cwd, choice, text: body,
              onCreated(threadId) {
                state.threadId = threadId
                state.cwd = cwd
                s.set(receipt, state)
              },
            })).outcome
          } catch (error) {
            if (!folder && !state.threadId) await rmdir(cwd).catch(() => {})
            throw error
          }
        } else result = await control({ command: 'new', agent: source, folder, text: body, choice })
      } catch (error) {
        if (!s.get(receipt)?.id) s.set(receipt, error.status === 422 ? null : { ...state, sending: false })
        throw error
      }
      if (s.get(receipt)?.id) return { id: s.get(receipt).id }
      check(['sent', 'review'].includes(result), '请核对客户端新对话，未自动重发', 409)
      state.sending = false
      state.review = result === 'review'
      s.set(receipt, state)
      if (state.review) return { waiting: true, review: true }
    }
    check(Date.now() - state.since < 600000, '确认窗口已过期，请从原客户端同步历史，不要重复发送', 409)
    // Only the server-assigned thread can acknowledge this intent, even when
    // another account posts identical text or the turn ACK was lost.
    const rows = direct
      ? state.threadId ? [{ id: state.threadId, path: state.cwd }] : []
      : await list(source, state.since)
    const matches = []
    for (const row of rows) {
      if (
        state.exclude.includes(row.id) ||
        (row.outside && (source !== 'antigravity' || project || row.path || !row.first)) ||
        (folder && !samePath(row.path, folder)) ||
        (row.first && row.first.trim() !== body)
      )
        continue
      const p = project || {
        id: 'unbound:' + hash(source + ':' + row.id),
        // No Project has no client working directory. Give the local room
        // its own empty directory, never the app's history or the user's home.
        ...(row.outside
          ? { outside: row.id, path: join(await realpath(s.folder), 'unbound-' + hash(source + ':' + row.id)) }
          : { path: row.path }),
        folder: true,
      }
      const record = await history(p, source, row.id).catch(() => null)
      const first = record?.messages?.[0]
      if (
        record?.agent === source &&
        record.client !== 'cli' &&
        first?.author === 'me' &&
        first.body.trim() === body &&
        (!first.at || first.at >= state.since)
      )
        matches.push({ p, record, thread: row.id })
    }
    check(matches.length <= 1, '有多条同文新会话，请从客户端选择对应记录，未自动重发', 409)
    if (!matches.length) {
      const current = s.get(receipt)
      if (current?.id) return { id: current.id }
      const canSubmitDraft =
        !direct && source === 'codex' &&
        current?.intent === intent &&
        !current.sending &&
        !current.draftRequested &&
        !current.review &&
        Date.now() - current.since >= 12000 &&
        !rows.some((row) => !current.exclude.includes(row.id))
      if (a.draftOnly) {
        check(
          a.checkOnly === true && canSubmitDraft && (!a.model || current.choice),
          '请核对原端，未重复发送',
          409,
        )
        s.set(receipt, { ...current, draftRequested: true })
        const result = await control({
          command: 'new',
          agent: source,
          folder,
          text: body,
          choice: current.choice,
          draftOnly: true,
        })
        check(result === 'sent', '请核对原端，未重复发送', 409)
      }
      return {
        waiting: true,
        review: state.review,
        ...(canSubmitDraft && !a.draftOnly ? { canSubmitDraft } : {}),
      }
    }
    const { p, record, thread } = matches[0]
    if (project) {
      check(
        engine.project(projectId)?.path === folder && (await verifyProject(s, p)) === folder,
        '项目已变化',
        409,
      )
    } else {
      const key = 'client-root:' + p.id
      if (p.outside && s.get(key)) {
        check(s.get(key).linked?.outside === thread, '客户端会话已变化', 409)
        await verifyProject(s, p)
      } else {
        if (p.outside) await mkdir(p.path, { mode: 0o700 })
        const root = await identity(p.path)
        check(samePath(root[0], p.path), '客户端目录已变化', 409)
        s.set(key, { linked: p, identity: root })
      }
    }
    const { id } = await importHistory(s, p, source, thread, async () => record)
    s.set(receipt, { intent, id })
    return { id }
  }
}
