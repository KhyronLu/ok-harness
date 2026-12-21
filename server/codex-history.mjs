import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { windows, localPath, samePath, pathKey } from './windows.mjs'
import { fileVersion } from './history-files.mjs'
import { importedPrompt } from './imported.mjs'
import { check, hash } from './store.mjs'
import { appServer } from './codex.mjs'
import { cachedCodexModels, desktopIndexAvailable, desktopReader, desktopThreads, indexedCLIThread } from './codex-desktop.mjs'
import { installed } from './runtime.mjs'
import { toolLog } from './tools.mjs'
const title = (t) =>
  (t.name?.trim() || importedPrompt(t.preview || '')?.body || textOnly(t.preview) || 'Codex 对话')
    .replace(/\s+/g, ' ')
    .slice(0, 160)
function textOnly(text = '') {
  if (importedPrompt(text)?.references.length) return text.trim()
  return text.replace(/^\s*# Files mentioned by the user:[\s\S]*?## My request:\s*/, '').trim()
}
// The same Mac user may sign into multiple Codex accounts. The project
// directory, not the currently selected login, is the boundary for this
// local-only browser. Individual reads remain scoped to the selected project.
function list(call, cwd, ids, cursor, archived = false) {
  return call('thread/list', {
    currentAccountOnly: false,
    modelProviders: [],
    // Windows clients disagree about drive case and extended path prefixes.
    // Filter every result locally against the full workspace instead.
    cwd: windows ? undefined : cwd,
    archived,
    sortKey: 'updated_at',
    useStateDbOnly: true,
    limit: 60,
    includedThreadIds: ids,
    cursor,
  })
}
export function visibleThread(t, cwd) {
  return (
    samePath(t.cwd, cwd) &&
    !t.parentThreadId &&
    !t.ephemeral &&
    !/claude|anthropic/i.test(t.model || '') &&
    ['vscode', 'cli', 'appServer'].includes(t.source)
  )
}
export async function codexThreads(project, cursor, archived = false) {
  let run = appServer
  if (process.platform === 'darwin' || (windows && desktopIndexAvailable())) {
    const cli = installed('codex')
    if (windows) check(!cursor || /^\d+$/.test(cursor), '请重新加载客户端会话列表', 409)
    if (archived && !windows && !cli) return { items: [] }
    if ((!archived || windows) && (!cursor || /^\d+$/.test(cursor))) {
      try {
        const page = desktopThreads(project, cursor, undefined, cli, archived)
        run = read => read(() => page)
      } catch (error) {
        // Never pass a local numeric cursor to an older client's CLI.
        if (windows || cursor || !cli) throw error
      }
    }
  }
  return run(async (call) => {
    let response, visible
    for (let n = 0; n < 12; n++) {
      response = await list(call, project.path, undefined, cursor, archived)
      visible = response.data.filter((t) => visibleThread(t, project.path))
      if (!windows || visible.length || !response.nextCursor || response.nextCursor === cursor) break
      cursor = response.nextCursor
    }
    return {
      items: visible
        .map((t) => ({
          source: 'codex',
          archived,
          id: t.id,
          agent: 'codex',
          title: title(t),
          updated: t.updatedAt * 1000,
          project: project.id,
        })),
      cursor: response.nextCursor,
    }
  })
}
export function visibleTurns(turns) {
  return turns.flatMap((turn) =>
    turn.items.flatMap((item) => {
      const user = item.type === 'userMessage'
      if (!user && (item.type !== 'agentMessage' || (item.phase && item.phase !== 'final_answer'))) return []
      const raw = user
        ? textOnly(
            item.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('\n'),
          )
        : item.text?.trim()
      if (!raw) return []
      return [
        {
          author: user ? 'me' : 'codex',
          body: raw.slice(0, 60000),
          at: item.startedAtMs || turn.startedAt * 1000 || undefined,
        },
      ]
    }),
  )
}
function isRollout(path, id) {
  const file = localPath(path)
  const base = join(homedir(), '.codex', 'sessions')
  return !!file && pathKey(file).startsWith(pathKey(base) + sep) && file.endsWith('-' + id + '.jsonl')
}
// Codex summaries expose only the last final_answer in a turn. During a long
// turn an earlier final can already be mirrored. Prove it is still present in
// the SAME turn before retaining it. Never infer equivalence from length or text alone.
async function recoverFinals(call, threadId, messages, turns, saved) {
  const match = (a, b) => a?.author === b?.author && a?.body === b?.body && a?.at && a.at === b.at
  for (let i = 0; i < saved.length && i < messages.length; i++) {
    const old = saved[i], latest = messages[i]
    if (old.author === latest.author && old.body === latest.body) continue
    const turnId = turns.get(latest)
    if (!turnId || old.author !== 'codex' || !old.at || !latest.at || old.at >= latest.at ||
        !i || !match(saved[i - 1], messages[i - 1]) || turns.get(messages[i - 1]) !== turnId) return
    const seen = new Set()
    const rows = []
    let cursor
    // Read only visible user messages and published final answers. A single
    // interrupted turn may include several user follow-ups and thousands of tools.
    for (let n = 0; n < 100; n++) {
      const page = await call('thread/items/list', {
        threadId, turnId, limit: 150, deferImages: true,
        deferOutput: { commandExecution: true, mcpToolCall: true }, sortDirection: 'asc', cursor,
      })
      for (const row of page.data) {
        if (row.turnId !== turnId) return
        const item = row.item
        if (item.type !== 'userMessage' && !(item.type === 'agentMessage' && item.phase === 'final_answer')) continue
        const [m] = visibleTurns([{ items: [item] }])
        if (!m) continue
        if (!m.at || (rows.length && m.at <= rows.at(-1).at)) return
        rows.push(m)
      }
      cursor = page.nextCursor
      if (!cursor) break
      if (seen.has(cursor)) return
      seen.add(cursor)
    }
    if (cursor || !match(rows[0], saved[i - 1]) || !match(rows[1], old) ||
        !match(rows.findLast((m) => m.author === 'codex'), latest)) return
    messages.splice(i, 1, ...rows.slice(1))

  }
}

function readChannel(project, id, archived, desktopOnly = false) {
  if (desktopOnly || (!archived && process.platform === 'darwin') || (windows && desktopIndexAvailable())) {
    try {
      const local = desktopReader(project, id, undefined, archived)
      if (local) return local
      if (windows) check(!desktopOnly && indexedCLIThread(project, id, undefined, archived),
        '无法核对 Codex 客户端记录，请检查会话与客户端版本', 409)
    } catch (err) {
      if (windows || process.env.OKH_CODEX_CLI === 'off') throw err
    }
  }
  check(process.env.OKH_CODEX_CLI !== 'off', '未找到可读的 Codex 客户端记录', 409)
  return appServer
}
// A desktop submission must never launch a CLI, even to verify the receipt.
export async function readCodexDesktop(project, id, follow) {
  const run = desktopReader(project, id)
  check(run, '无法核对 Codex 客户端会话，请检查客户端版本和当前项目', 409)
  return readCodex(project, id, false, follow, run)
}
export async function readCodex(project, id, archived = false, follow, run = readChannel(project, id, archived)) {
  const saved = follow?.saved
  if (follow?.historyOnly) follow = undefined
  return run(async (call) => {
    const response = await list(call, project.path, [id], undefined, archived)
    let t = response.data.find((t) => t.id === id && visibleThread(t, project.path))
    // The fast state index can omit a known rollout. Only recover it with
    // an exact ID, matching workspace and a real, unarchived local file.
    if (!t && !response.data.length && follow && !archived && /^[a-f0-9-]{36}$/i.test(id)) {
      const detail = await call('thread/read', { threadId: id, includeTurns: false }).catch(() => null)
      const x = detail?.thread
      if (
        x?.id === id &&
        visibleThread(x, project.path) &&
        isRollout(x.path, id) &&
        (await fileVersion(localPath(x.path)))
      )
        t = x
    }
    check(t, '这条对话不属于当前项目或已归档', 404)
    // A path returned by the verified thread is only a change hint.
    let file, head, activity, native
    if (follow && isRollout(t.path, id)) file = await fileVersion(localPath(t.path))
    const turns = new Map()
    let cursor,
      messages = []
    const seen = new Set()
    do {
      const recent = await call('thread/turns/list', {
        threadId: t.id,
        limit: 50,
        deferImages: true,
        itemsView: 'summary',
        sortDirection: 'desc',
        cursor,
      })
      const latest = recent.data[0]
      const page = recent.data.reverse().flatMap((turn) => {
        const rows = visibleTurns([turn])
        if (saved) for (const row of rows) turns.set(row, turn.id)
        return rows
      })
      if (follow && !cursor && page.length && latest) {
        const pair = recent.data.slice(-2)
        native = {
          title: title(t),
          turn: latest.id,
          running: latest.status === 'inProgress',
          client: t.source,
          // The desktop connector can represent the first inputs as app actions
          // instead of user messages. Do not import their tool payloads.
          appActions:
            pair.length === 2 &&
            pair.every((turn) => {
              const rows = visibleTurns([turn])
              return (
                turn.status === 'completed' &&
                rows.length === 1 &&
                rows[0].author === 'codex' &&
                turn.items.some(
                  (i) =>
                    i.type === 'functionCallOutput' &&
                    i.namespace === 'codex_app' &&
                    ['create_thread', 'send_message_to_thread'].includes(i.name),
                )
              )
            }),
          model: t.model,
          ended: !!latest.completedAt && ['interrupted', 'failed'].includes(latest.status),
        }
        head = hash(JSON.stringify([latest.id, latest.status, page, t.model, t.reasoningEffort]))
        const last = page.at(-1)
        const pending = last.author === 'me'
        if (
          pending ||
          follow.last?.author !== last.author ||
          last.at !== follow.last?.at ||
          last.body !== follow.last?.body
        ) {
          activity = await turnSteps(call, t.id, { turn: latest, offset: 0 }, true, pending)
        }
        // No visible message changed since the last verified snapshot.
        if (head === follow.head) return { file, head, activity, native }
      }
      messages = page.concat(messages)
      cursor = recent.nextCursor
      if (seen.has(cursor)) break
      seen.add(cursor)
    } while (cursor && messages.length < 2000 && seen.size < 40)
    if (saved && !cursor) await recoverFinals(call, t.id, messages, turns, saved())
    return {
      ...(follow ? { file, head, activity, native } : {}),
      title: title(t),
      client: t.source === 'cli' ? 'cli' : undefined,
      agent: 'codex',
      model: t.model,
      effort: t.reasoningEffort,
      messages,
      archived,
      limited: !!cursor,
      updated: t.updatedAt * 1000,
    }
  })
}

export async function codexModels() {
  if (windows || process.platform === 'darwin') {
    const cached = cachedCodexModels()
    if (cached.length) return cached
  }
  return appServer(async (call) => {
    const { data } = await call('model/list', { limit: 100, includeHidden: false })
    return data
      .filter((m) => !m.hidden)
      .map((m) => ({
        id: m.model || m.id,
        label: m.displayName || m.id,
        isDefault: m.isDefault,
        defaultEffort: m.defaultReasoningEffort,
        efforts: (m.supportedReasoningEfforts || []).map((x) => ({
          value: x.reasoningEffort,
          label: x.reasoningEffort,
        })),
      }))
  })
}

// Match a saved message in this project before fetching its items. Old
// imports predate turn ids. Never trust an arbitrary thread or turn id from UI.
export async function codexActivity(project, origin, target, run = readChannel(project, origin.id, origin.archived,
  windows && origin.client !== 'cli')) {
  return run(
    async (call) => {
      const threadId = origin.id
      const response = await list(call, project.path, [threadId], undefined, !!origin.archived)
      check(
        response.data.some((t) => t.id === threadId && visibleThread(t, project.path)),
        '原会话不在此项目中，请刷新项目',
        404,
      )
      let cursor, found
      const visited = new Set()
      do {
        const page = await call('thread/turns/list', {
          threadId,
          limit: 50,
          itemsView: 'summary',
          deferImages: true,
          sortDirection: 'desc',
          cursor,
        })
        for (const [offset, turn] of page.data.entries()) {
          const match = visibleTurns([turn]).some(
            (m) => m.author === target.author && m.at === target.at && m.body === target.body,
          )
          if (match) {
            check(!found, '无法唯一定位这条记录', 409)
            found = { turn, offset, cursor }
          }
        }
        if (found || !page.nextCursor || visited.has(page.nextCursor)) break
        cursor = page.nextCursor
        visited.add(cursor)
      } while (visited.size < 40)
      check(found, '无法对应原会话中的消息，保留本地记录', 404)
      return turnSteps(call, threadId, found)
    },
    { timeout: 30000 },
  )
}

async function turnSteps(call, threadId, found, latest = false, pending = false) {
  const turnId = found.turn.id
  const log = toolLog(Date.now, () => {})
  const consume = (item) => {
    if (!item) return
    if (item.type === 'agentMessage' && item.phase !== 'commentary') return
    log.codex(item, !['inProgress', 'running', 'pending'].includes(item.status))
  }
  // For live tasks, page backwards so the cap always includes the newest commands.
  const pages = []
  let next,
    limited = false
  const seen = new Set()
  do {
    let page
    try {
      page = await call('thread/items/list', {
        threadId,
        turnId,
        limit: 150,
        deferImages: true,
        deferOutput: { commandExecution: true, mcpToolCall: true },
        cursor: next,
        sortDirection: latest ? 'desc' : 'asc',
      })
    } catch (error) {
      // The legacy store has no item pagination. Position the cursor
      // using summaries so we still read only this one full turn.
      if (next) throw error
      let start = found.cursor
      if (found.offset) {
        const previous = await call('thread/turns/list', {
          threadId,
          limit: found.offset,
          itemsView: 'summary',
          sortDirection: 'desc',
          cursor: start,
        })
        start = previous.nextCursor
        check(start, '原会话已变化，请重新展开', 409)
      }
      const selected = await call('thread/turns/list', {
        threadId,
        limit: 1,
        itemsView: 'full',
        sortDirection: 'desc',
        cursor: start,
      })
      check(selected.data[0]?.id === turnId, '原会话已变化，请重新展开', 409)
      for (const item of selected.data[0].items) consume(item)
      break
    }
    for (const record of page.data) {
      check(record.turnId === turnId, '原会话已变化，请重新展开', 409)
      if (!latest) consume(record.item)
    }
    if (latest) pages.push(page.data)
    next = page.nextCursor
    if (!next) break
    if (seen.has(next) || seen.size >= (latest ? 5 : 49)) {
      limited = true
      break
    }
    seen.add(next)
  } while (next)
  for (const page of pages.reverse()) for (const record of page.reverse()) consume(record.item)
  return { ...(log.timeline(!pending) || { steps: [] }), limited }
}

// Explicit discovery only. One read-only app-server session for the entire
// index. No rollout files, turn requests, titles or previews leave this step.
export async function codexIndex(archives, run = appServer) {
  return run(async (call) => {
    const rows = []
    async function pages(fetch, visit) {
      let cursor
      const seen = new Set()
      do {
        const page = await fetch(cursor)
        for (const item of page.data) visit(item)
        cursor = page.nextCursor
        if (cursor && (seen.has(cursor) || seen.size >= 499)) return false
        seen.add(cursor)
      } while (cursor)
      return true
    }
    // Older CLIs only implement thread/list. They still expose projects
    // with conversations, but not empty pinned folders.
    await pages(
      (cursor) => call('project/list', { cursor }),
      (p) => {
        for (const root of p.roots || []) rows.push({ path: root.path, source: 'codex' })
      },
    ).catch(() => {})
    let partial = false
    for (const archived of archives ? [false, true] : [false]) {
      const ok = await pages(
        (cursor) => list(call, undefined, undefined, cursor, archived),
        (t) => {
          if (visibleThread(t, t.cwd)) rows.push({ path: t.cwd, source: 'codex', id: t.id, archived })
        },
      ).catch(() => false)
      if (!ok) partial = true
    }
    return { rows, partial }
  })
}
