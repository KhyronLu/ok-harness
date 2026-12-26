// Conversations the user has put away.
//
// An archived one only leaves the sidebar. A deleted one moves from `room:` to
// `trash:`, together with its side chats, so nothing else in the app can see
// or continue it. It can be brought back until it is removed for good.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { check } from './store.mjs'

export const keepDeleted = 30 * 24 * 60 * 60 * 1000
const trashKey = (id) => 'trash:' + id
const hiddenKey = (origin) => 'hidden:' + origin.source + ':' + origin.id
const chosen = (ids) => {
  check(
    Array.isArray(ids) && ids.length && ids.length <= 500 && ids.every((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)),
    '请选择对话',
  )
  return [...new Set(ids)]
}

// `busy` says why a conversation cannot be put away right now. `released` lets
// go of what other parts of the app hold for it.
export function library(s, { busy = () => '', released = () => {} } = {}) {
  const erase = (key) => s.db.prepare('DELETE FROM records WHERE k=?').run(key)
  const count = s.db.prepare('SELECT count(*) AS n FROM msgs WHERE room=?')
  const mirrored = (r) => r.origin?.id && !r.origin.detached
  // Saving a room also moves it to the top of the list, which none of these should.
  const put = (r) => s.set('room:' + r.id, r)

  function archive(ids, on) {
    s.tx(() => {
      for (const id of chosen(ids)) {
        const r = s.room(id)
        check(!r.sideOf, '侧边聊天跟随它的主对话')
        if (on) r.archived = Date.now()
        else delete r.archived
        put(r)
      }
    })
  }
  function trash(ids) {
    ids = chosen(ids)
    const all = s.rooms()
    const groups = ids.map((id) => {
      const r = s.room(id)
      check(!r.sideOf, '请从主对话删除侧边聊天')
      return [r, ...all.filter((x) => x.sideOf === id)]
    })
    for (const r of groups.flat()) {
      const reason = busy(r)
      check(!reason, '「' + r.topic + '」' + reason, 409)
      const user = all.find((x) => x.contextSource?.id === r.id && !ids.includes(x.id))
      check(!user, '群聊「' + user?.topic + '」还在使用「' + r.topic + '」的历史，请先删除那个群聊', 409)
    }
    s.tx(() => {
      const at = Date.now()
      for (const rooms of groups) {
        s.set(trashKey(rooms[0].id), { id: rooms[0].id, at, rooms })
        for (const r of rooms) {
          erase('room:' + r.id)
          if (mirrored(r)) s.set(hiddenKey(r.origin), { at })
        }
      }
    })
    for (const r of groups.flat()) released(r.id)
  }
  function restore(ids) {
    const wanted = chosen(ids)
    s.tx(() => {
      while (wanted.length) {
        const item = s.get(trashKey(wanted.shift()))
        check(item, '这条对话已经永久删除', 404)
        for (const r of item.rooms) {
          if (mirrored(r)) {
            // The client's conversation may have been opened again meanwhile.
            const twin = s.rooms().find(
              (x) => mirrored(x) && x.project === r.project && x.origin.source === r.origin.source && x.origin.id === r.origin.id,
            )
            if (twin) {
              r.origin.detached = true
              r.independent = true
              r.topic = r.topic.slice(0, 190) + ' · 本地副本'
            }
            erase(hiddenKey(r.origin))
          }
          const from = r.contextSource?.id
          if (from && !s.get('room:' + from)) {
            if (s.get(trashKey(from))) wanted.push(from)
            else delete r.contextSource
          }
          delete r.archived
          put(r)
        }
        erase(trashKey(item.id))
      }
    })
  }
  // Everything stored for a conversation except anonymous usage numbers.
  function wipe(id) {
    const own = 'SELECT seq FROM msgs WHERE room=?'
    for (const { v } of s.db.prepare("SELECT v FROM records WHERE k IN (SELECT 'files:'||seq FROM msgs WHERE room=?)").all(id))
      for (const file of JSON.parse(v) || []) {
        erase('blob:' + file.id)
        erase('text:' + file.id)
      }
    for (const kind of ['detail:', 'files:', 'activity:'])
      s.db.prepare(`DELETE FROM records WHERE k IN (SELECT '${kind}'||seq FROM msgs WHERE room=?)`).run(id)
    s.db.prepare(`DELETE FROM receipts WHERE json_valid(v) AND json_extract(v,'$.seq') IN (${own})`).run(id)
    s.db.prepare('DELETE FROM msgs WHERE room=?').run(id)
    for (const kind of ['failed-activity:', 'reviews:', 'undone:', 'undo:', 'run:', 'gemini-link:', 'gemini-pending:', 'grok-pending:', 'tree-counter:', 'session:'])
      erase(kind + id)
    s.db.prepare('DELETE FROM records WHERE k GLOB ?').run('session:' + id + '#*')
  }
  async function purge(ids) {
    ids = chosen(ids)
    const items = ids.map((id) => s.get(trashKey(id)))
    check(items.every(Boolean), '请先删除对话，再从「最近删除」里永久删除', 404)
    const rooms = items.flatMap((item) => item.rooms)
    s.tx(() => {
      for (const t of s.list('task:'))
        if (rooms.some((r) => r.id === t.meetingId)) {
          wipe(t.id)
          erase('task:' + t.id)
        }
      for (const r of rooms) wipe(r.id)
      for (const id of ids) erase(trashKey(id))
    })
    // The folder a conversation without a project ran in.
    for (const r of rooms) await rm(join(s.folder, 'sessions', r.id), { recursive: true, force: true }).catch(() => {})
  }
  const deleted = () =>
    s
      .list('trash:')
      .map(({ id, at, rooms: [r, ...sides] }) => ({
        id,
        at,
        until: at + keepDeleted,
        topic: r.topic,
        kind: r.kind,
        group: r.group,
        members: r.members,
        project: r.project,
        messages: count.get(id).n,
        sides: sides.length,
      }))
      .sort((a, b) => b.at - a.at)
  return {
    archive,
    trash,
    restore,
    purge,
    deleted,
    // A deleted import stays out of the project list until its client adds to it.
    hidden: (source, id, updated) => {
      const mark = s.get(hiddenKey({ source, id }))
      return !!mark && !(updated > mark.at)
    },
    reveal: (source, id) => erase(hiddenKey({ source, id })),
    wake(id) {
      const r = s.get('room:' + id)
      if (!r?.archived) return
      delete r.archived
      put(r)
    },
    sweep: (now = Date.now()) => {
      const old = s.list('trash:').filter((item) => item.at < now - keepDeleted).map((item) => item.id).slice(0, 500)
      return old.length ? purge(old) : undefined
    },
  }
}
