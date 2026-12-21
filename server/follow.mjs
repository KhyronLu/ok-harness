import { readAgent } from './agent-history.mjs'
import { readCodex, readCodexDesktop } from './codex-history.mjs'
import { readDesktop } from './desktop-history.mjs'
import { fileVersion } from './history-files.mjs'
import { mirror, syncHistory } from './projects.mjs'
import { check, hash } from './store.mjs'

export function nativeSnapshot(project, origin, follow) {
  if (follow?.desktopOnly && origin.source === 'codex') return readCodexDesktop(project, origin.id, follow)
  if (origin.source === 'codex') return readCodex(project, origin.id, false, follow)
  if (origin.source === 'dsh') return readAgent('dsh', project, origin.id, false, undefined, follow)
  return readDesktop(origin.source, project, origin.id, false, undefined, follow)
}

// Demand driven: no background watchers, spawned models or subscriptions left
// alive after closing a view. Multiple local windows share the same in-flight read.
export function historyFollower(s, read = nativeSnapshot, now = Date.now, shared) {
  const cache = new Map()
  const running = new Map()
  async function refresh(project, id, force) {
    const origin = mirror(s, project, id)
    check(
      !origin.archived &&
        typeof origin.id === 'string' &&
        /^[a-zA-Z0-9-]{8,80}$/.test(origin.id) &&
        ['codex', 'antigravity', 'claude', 'dsh'].includes(origin.source),
      '仅可跟随本项目未归档的原会话',
      403,
    )
    const key = JSON.stringify([project.path, origin.source, origin.id])
    const entry = !force && cache.get(id)
    const last = s.db
      .prepare('SELECT author,body,at FROM msgs WHERE room=? ORDER BY seq DESC LIMIT 1')
      .get(id)
    const prior = entry?.key === key && entry.result.through === origin.through ? entry : null
    if (prior) {
      const age = now() - prior.checked
      // Also revalidate periodically for rotation, archive, or a switch
      // between Antigravity's full and abbreviated transcripts.
      if (
        age < 850 ||
        (prior.file && age < 30000 && (await fileVersion(prior.file.path))?.version === prior.file.version)
      ) {
        return prior.result
      }
    }
    let record
    const { added } = await syncHistory(s, project, id, async (_project, _id, _archived, sync) => {
      const desktopOnly = (process.platform === 'win32' || process.platform === 'darwin') && origin.source === 'codex' && origin.client !== 'cli'
      record = await read(project, origin, { last, head: prior?.head, saved: sync?.saved, desktopOnly })
      return record
    })
    const through = s.room(id).origin.through
    const trailing = record.trailing
    const pending = (record.messages?.at(-1) ?? last)?.author === 'me'
    const activity = pending || added ? record.activity : prior?.result.activity
    const active = !record.native?.ended && (pending || !!trailing || !!record.native?.running)
    const version = hash(JSON.stringify([through, active, activity, trailing]))
    const result = {
      through,
      pending: active,
      activity,
      trailing,
      version,
      native: record.native,
    }
    cache.delete(id)
    cache.set(id, { key, checked: now(), file: record.file, head: record.head, result })
    if (cache.size > 8) cache.delete(cache.keys().next().value)
    return result
  }
  return async (project, id, version, internal = false, force = false) => {
    // A write must validate the on-disk target even just after a cached read.
    while (force && running.has(id)) await running.get(id)
    if (!running.has(id))
      running.set(
        id,
        refresh(project, id, force).finally(() => running.delete(id)),
      )
    const result = await running.get(id)
    // Recheck after asynchronous reads, including cache hits.
    const origin = mirror(s, project, id)
    check(origin.through === result.through, '会话已变化，请重试', 409)
    const { native, ...visible } = result
    if (internal) return result
    if (shared && origin.source === 'codex' && native?.running) {
      visible.preview = shared.preview(origin.id, native.turn)
      if (visible.preview) visible.version = hash(JSON.stringify([visible.version, visible.preview]))
    }
    return version === visible.version
      ? { unchanged: true, through: result.through, pending: result.pending }
      : visible
  }
}
