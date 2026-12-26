import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAcp } from './acp.mjs'
import { openCodex } from './codex.mjs'
import { imageFiles } from './local.mjs'
import { check, hash } from './store.mjs'
import { samePath } from './windows.mjs'
import { estimate } from './usage.mjs'

const key = (room) => 'session:' + room
// How the history readers name the sessions this app created.
const nativeId = { antigravity: (id) => hash('agy:antigravity-cli:' + id), dsh: (id) => hash('dsh:' + id) }
export const ownSession = (s, source, id) => !!s.get('own-session:' + source + ':' + id)

// One agent session per conversation, or per member of a group. The process
// stays open between messages and closes when idle; a provider that can resume
// reopens the same session by id. The room's own messages remain the record of truth: whenever the session
// may not match them, a new one starts from the saved history.
export function agentSessions(
  s,
  {
    idleMs = 15 * 60 * 1000,
    quietMs = 10 * 60 * 1000,
    cancelMs = 4000,
    max = 6,
    open = (provider, options) => (provider === 'codex' ? openCodex(options) : openAcp(provider, options)),
  } = {},
) {
  const live = new Map()
  const gap = s.db.prepare('SELECT 1 FROM msgs WHERE room=? AND seq>? AND seq<? LIMIT 1')

  function release(room, entry = live.get(room)) {
    if (!entry) return
    clearTimeout(entry.timer)
    if (live.get(room) === entry) live.delete(room)
    void entry.link.close()
  }
  function rest(room, entry) {
    clearTimeout(entry.timer)
    entry.used = Date.now()
    entry.timer = setTimeout(() => release(room, entry), idleMs)
    entry.timer.unref()
    const idle = [...live].filter(([, e]) => !e.busy).sort(([, a], [, b]) => a.used - b.used)
    while (live.size > max && idle.length) release(...idle.shift())
  }
  function drop(room) {
    release(room)
    if (s.get(key(room))) s.set(key(room), null)
  }

  // `fresh` is the full prompt with history, `text` only the new message. A
  // group passes `since` instead: what to add for a session that has seen the
  // discussion up to a message, or null to start over. With `most`, a session
  // also starts over once that many tokens were added to what it began with.
  async function turn({
    room, slot = room, since, most = 0, member, provider, cwd, sandbox = 'read-only', model, effort, first, last,
    text, fresh, stamp = '', restart = false, images = [], signal, delta, meter, approve, onStart = () => {},
  }) {
    signal.throwIfAborted()
    if (!cwd) {
      cwd = join(realpathSync(s.folder), 'sessions', room)
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
    }
    let entry = live.get(slot)
    // A stopped answer may still be winding down in the same session.
    if (entry?.settling) await entry.settling
    signal.throwIfAborted()
    const old = s.get(key(slot))
    let matches =
      !restart &&
      old?.member === member &&
      old.provider === provider &&
      old.sandbox === sandbox &&
      old.stamp === stamp &&
      samePath(old.cwd, cwd) &&
      (provider !== 'codex' || old.model === (model || '')) &&
      // Before 0.8.3 these were opened with write access, which a session keeps.
      (provider !== 'dsh' || !!old.mode) &&
      // Something was said that this session never saw.
      (since || !gap.get(room, old.through, first))
    if (matches && since) {
      text = since(old.through)
      matches = text != null && (!most || (old.added || 0) + estimate(text) <= most)
    }
    entry = live.get(slot)
    if (entry && (!matches || !entry.link.alive() || entry.id !== old.id)) {
      release(slot, entry)
      entry = null
    }
    let resumed = !!entry
    let link = entry?.link
    if (!link && matches && old.resumable)
      link = await open(provider, { cwd, resume: old.id, mode: old.mode, sandbox, signal }).then(
        (link) => {
          resumed = true
          return link
        },
        () => null,
      )
    signal.throwIfAborted()
    link ||= await open(provider, { cwd, model, sandbox, signal })
    if (signal.aborted) {
      void link.close()
      signal.throwIfAborted()
    }
    if (!entry) {
      entry = { link, id: link.id }
      live.set(slot, entry)
    }
    clearTimeout(entry.timer)
    entry.busy = true
    s.tx(() => {
      s.set(key(slot), {
        member, provider, id: link.id, cwd, sandbox, stamp,
        model: model || '', mode: link.mode, resumable: link.resumable, through: last,
        ...(since ? { added: resumed ? (old.added || 0) + estimate(text) : 0 } : {}),
      })
      if (nativeId[provider]) s.set('own-session:' + provider + ':' + nativeId[provider](link.id), true)
    })
    onStart(resumed, resumed ? text : fresh)

    let quiet, temp, stop
    const stopped = new Promise((_, reject) => {
      stop = reject
    })
    stopped.catch(() => {})
    // A long task is fine while the agent keeps reporting progress.
    const active = () => {
      clearTimeout(quiet)
      quiet = setTimeout(() => stop(new Error('响应超时')), quietMs)
    }
    const abort = () => stop(new Error('已停止'))
    signal.addEventListener('abort', abort, { once: true })
    let running
    try {
      active()
      if (images.length && provider === 'codex') {
        temp = mkdtempSync(join(tmpdir(), 'okh-'))
        images = imageFiles(temp, images)
      }
      running = link.prompt({
        text: resumed ? text : fresh, images, model, effort, meter, active, approve,
        delta: (value) => {
          if (!signal.aborted) delta(value)
        },
      })
      const answer = await Promise.race([running, stopped])
      if (since)
        try {
          const record = s.get(key(slot))
          if (record?.id === link.id) s.set(key(slot), { ...record, added: (record.added || 0) + estimate(answer) })
        } catch {
          // Only a count. A full disk must not cost the answer.
        }
      return answer
    } catch (err) {
      if (signal.aborted) {
        // Ask the agent to stop and keep the session. Close it if it does not.
        entry.settling = Promise.race([
          Promise.all([link.cancel(), running?.catch(() => {})]).then(() => true),
          new Promise((resolve) => setTimeout(resolve, cancelMs).unref()),
        ])
          .catch(() => false)
          .then((ok) => {
            entry.settling = null
            if (!ok) release(slot, entry)
          })
      } else drop(slot)
      throw err
    } finally {
      clearTimeout(quiet)
      signal.removeEventListener('abort', abort)
      entry.busy = false
      if (live.get(slot) === entry) rest(slot, entry)
      if (temp) void rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
    }
  }
  return {
    turn,
    drop,
    // Every member's session of a finished group.
    dropGroup(room) {
      for (const slot of [...live.keys()]) if (slot.startsWith(room + '#')) release(slot)
      s.db.prepare('DELETE FROM records WHERE k GLOB ?').run(key(room + '#*'))
    },
    // The saved reply is part of what the session already knows.
    commit(room, seq) {
      const record = s.get(key(room))
      if (record) s.set(key(room), { ...record, through: seq })
    },
    canSteer: (room) => {
      const entry = live.get(room)
      return !!(entry?.busy && entry.link.steer)
    },
    async steer(room, text) {
      const entry = live.get(room)
      check(entry?.busy && entry.link.steer, '当前成员不支持插入说明', 409)
      await entry.link.steer(text)
    },
    close() {
      for (const [room, entry] of live) release(room, entry)
    },
    size: () => live.size,
  }
}
