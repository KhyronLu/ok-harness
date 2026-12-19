import { importedPrompt } from './imported.mjs'
import { check } from './store.mjs'
import { appServer } from './codex.mjs'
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
// local-only browser. Never scan rollouts or ask for unrelated projects.
function list(call, cwd, ids, cursor, archived = false) {
  return call('thread/list', {
    currentAccountOnly: false,
    modelProviders: [],
    cwd,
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
    t.cwd === cwd &&
    !t.parentThreadId &&
    !t.ephemeral &&
    !/claude|anthropic/i.test(t.model || '') &&
    ['vscode', 'cli', 'appServer'].includes(t.source)
  )
}
export async function codexThreads(project, cursor, archived = false) {
  return appServer(async (call) => {
    const response = await list(call, project.path, undefined, cursor, archived)
    return {
      items: response.data
        .filter((t) => visibleThread(t, project.path))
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
export async function readCodex(project, id, archived = false) {
  return appServer(async (call) => {
    const response = await list(call, project.path, [id], undefined, archived)
    const t = response.data.find((t) => t.id === id && visibleThread(t, project.path))
    check(t, '这条对话不属于当前项目或已归档', 404)
    let cursor,
      messages = []
    const seen = new Set()
    do {
      const recent = await call('thread/turns/list', {
        threadId: t.id,
        limit: 50,
        itemsView: 'summary',
        sortDirection: 'desc',
        cursor,
      })
      messages = visibleTurns(recent.data.reverse()).concat(messages)
      cursor = recent.nextCursor
      if (seen.has(cursor)) break
      seen.add(cursor)
    } while (cursor && messages.length < 2000 && seen.size < 40)
    return {
      title: title(t),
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
export async function codexActivity(project, origin, target, run = appServer) {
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
      const turnId = found.turn.id
      const log = toolLog(Date.now, () => {})
      const consume = (item) => {
        if (!item) return
        if (item.type === 'agentMessage' && item.phase !== 'commentary') return
        log.codex(item, !['inProgress', 'running', 'pending'].includes(item.status))
      }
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
            sortDirection: 'asc',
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
          consume(record.item)
        }
        next = page.nextCursor
        if (!next) break
        if (seen.has(next) || seen.size >= 49) {
          limited = true
          break
        }
        seen.add(next)
      } while (next)
      return { ...(log.timeline(true) || { steps: [] }), limited }
    },
    { timeout: 30000 },
  )
}
