import { check } from './store.mjs'
import { appServer } from './codex.mjs'
const title = (t) =>
  (t.name?.trim() || textOnly(t.preview) || 'Codex 对话').replace(/\s+/g, ' ').slice(0, 160)
function textOnly(text = '') {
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
