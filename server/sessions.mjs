import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAcp } from './acp.mjs'
import { openCodex } from './codex.mjs'
import { imageFiles } from './local.mjs'
import { check, hash } from './store.mjs'
import { samePath } from './windows.mjs'

const key = (room) => 'session:' + room
// How the history readers name the sessions this app created.
const nativeId = { antigravity: (id) => hash('agy:antigravity-cli:' + id), dsh: (id) => hash('dsh:' + id) }
export const ownSession = (s, source, id) => !!s.get('own-session:' + source + ':' + id)

// One agent session per conversation. The process stays open between messages
// and closes when idle; a provider that can resume reopens the same session by
// id. The room's own messages remain the record of truth: whenever the session
// may not match them, a new one starts from the saved history.
export function agentSessions(
  s,
  {
    idleMs = 15 * 60 * 1000,
    quietMs = 10 * 60 * 1000,
    cancelMs = 4000,
    max = 4,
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

  // `fresh` is the full prompt with history, `text` only the new message.
  async function turn({
    room, member, provider, cwd, sandbox = 'read-only', model, effort, first, last,
    text, fresh, stamp = '', restart = false, images = [], signal, delta, meter, onStart = () => {},
  }) {
    signal.throwIfAborted()
    if (!cwd) {
      cwd = join(realpathSync(s.folder), 'sessions', room)
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
    }
    let entry = live.get(room)
    // A stopped answer may still be winding down in the same session.
    if (entry?.settling) await entry.settling
    signal.throwIfAborted()
    const old = s.get(key(room))
    const matches =
      !restart &&
      old?.member === member &&
      old.provider === provider &&
      old.sandbox === sandbox &&
      old.stamp === stamp &&
      samePath(old.cwd, cwd) &&
      (provider !== 'codex' || old.model === (model || '')) &&
      // Something was said that this session never saw.
      !gap.get(room, old.through, first)
    entry = live.get(room)
    if (entry && (!matches || !entry.link.alive() || entry.id !== old.id)) {
      release(room, entry)
      entry = null
    }
    let resumed = !!entry
    let link = entry?.link
    if (!link && matches && old.resumable)
      link = await open(provider, { cwd, resume: old.id, mode: old.mode, signal }).then(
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
      live.set(room, entry)
    }
    clearTimeout(entry.timer)
    entry.busy = true
    s.tx(() => {
      s.set(key(room), {
        member, provider, id: link.id, cwd, sandbox, stamp,
        model: model || '', mode: link.mode, resumable: link.resumable, through: last,
      })
      if (nativeId[provider]) s.set('own-session:' + provider + ':' + nativeId[provider](link.id), true)
    })
    onStart(resumed)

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
        text: resumed ? text : fresh, images, model, effort, meter, active,
        delta: (value) => {
          if (!signal.aborted) delta(value)
        },
      })
      return await Promise.race([running, stopped])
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
            if (!ok) release(room, entry)
          })
      } else drop(room)
      throw err
    } finally {
      clearTimeout(quiet)
      signal.removeEventListener('abort', abort)
      entry.busy = false
      if (live.get(room) === entry) rest(room, entry)
      if (temp) void rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
    }
  }
  return {
    turn,
    drop,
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
