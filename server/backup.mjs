// Daily copies of the database, and putting one back.
//
// Copies sit next to the database. They undo a mistake or a damaged file, not
// the loss of the disk. Sign-ins, pairings and connector keys are left out.
import { backup, DatabaseSync } from 'node:sqlite'
import { chmod, mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { backupRecord, check, storageIssue, uid } from './store.mjs'
import { newer } from './service.mjs'
import pkg from '../package.json' with { type: 'json' }

const keep = { daily: 7, manual: 5, before: 3 }
const maxTotal = 2 * 1024 ** 3
const spare = 200 * 1024 ** 2
const hour = 60 * 60 * 1000
const name = /^(data-\d{4}-\d{2}-\d{2}(?:-\d{6})?-(daily|manual|before))(?:-(\d+))?\.sqlite$/
const sequence = (file) => Number(name.exec(file)[3] || 1)
// Belongs to this installation, never to a copy: who may connect, what is
// running, and worktrees that exist on disk.
const local = `(k GLOB 'auth:*' OR k GLOB 'pair:*' OR k GLOB 'stop:*' OR k GLOB 'phone:*' OR k GLOB 'phone-action:*'
  OR k GLOB 'access:*' OR k GLOB 'team-tree:*' OR k GLOB 'backup-*'
  OR k IN ('nonce','webhook','lan-cert','mobile-vapid','claude-method','service-update','last-crash'))`
const tables = { msgs: 'seq,room,author,body,at,mentions', usage_events: 'seq,at,body', receipts: 'actor,op,key,v', records: 'k,v' }
const two = (n) => String(n).padStart(2, '0')
const day = (at) => {
  const d = new Date(at)
  return [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join('-')
}
const clock = (at) => {
  const d = new Date(at)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(two).join('')
}
const counts = (db) => ({
  rooms: db.prepare("SELECT count(*) AS n FROM records WHERE k GLOB 'room:*' AND json_extract(v,'$.sideOf') IS NULL").get().n,
  messages: db.prepare('SELECT count(*) AS n FROM msgs').get().n,
})
const matches = (db, info) => {
  const { rooms, messages } = counts(db)
  return rooms === info.rooms && messages === info.messages
}
const invalid = '这份备份没有通过检查，现在的内容没有改动'

// Update preferences share a record with automatic check times. Only the
// user's choices matter for a backup.
function updatePreferences(s) {
  const release = s.get('release')
  return release?.off || release?.skipped ? JSON.stringify([!!release.off, release.skipped]) : ''
}

export function backups(s, { now = Date.now, free = async (dir) => { const v = await statfs(dir); return v.bavail * v.bsize } } = {}) {
  const dir = join(s.folder, 'backups')
  let running, timer
  const one = (fn) => {
    check(!running, '正在备份，请稍候', 409)
    running = fn().finally(() => (running = null))
    return running
  }
  async function make(kind, restoring) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const size = (await stat(join(s.folder, 'data.sqlite'))).size
    check((await free(dir)) > size + spare, '磁盘空间不足，没有备份', 507)
    const at = now()
    // Install a fresh marker before copying. A write made while SQLite is
    // copying removes it, so that change can't be mistaken for a saved one.
    // Only a successful copy publishes the matching token in backup-last.
    const state = s.set('backup-clean', uid())
    const prefs = updatePreferences(s)
    const temp = join(dir, '.' + uid() + '.tmp')
    try {
      await backup(s.db, temp, { rate: 500 })
      const db = new DatabaseSync(temp)
      let info
      try {
        db.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON')
        db.exec('DELETE FROM records WHERE ' + local)
        info = { at, kind, version: pkg.version, ...counts(db) }
        db.prepare('INSERT INTO records VALUES (?,?)').run('backup-info', JSON.stringify(info))
        check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', '备份没有通过检查，请再试一次', 500)
      } finally {
        db.close()
      }
      await chmod(temp, 0o600)
      // The user can undo a restore within the very same second. The safety
      // copy must not overwrite the one they're about to restore.
      const stem = 'data-' + day(at) + (kind === 'daily' ? '' : '-' + clock(at)) + '-' + kind
      let next = 1
      for (const f of await readdir(dir))
        if (name.exec(f)?.[1] === stem) next = Math.max(next, sequence(f) + 1)
      check(Number.isSafeInteger(next), '备份文件名有冲突，请稍后重试', 409)
      const file = stem + (next > 1 ? '-' + next : '') + '.sqlite'
      await rename(temp, join(dir, file))
      s.set('backup-last', { at, day: kind === 'daily' ? day(at) : s.get('backup-last')?.day, state, prefs })
      await tidy([file, restoring])
      // A manual copy can also resolve an automatic failure. Otherwise the
      // matching clean marker would leave the warning visible indefinitely.
      if (s.get('backup-issue')) s.set('backup-issue', null)
      return { file, ...info }
    } finally {
      for (const end of ['', '-journal', '-wal', '-shm']) await rm(temp + end, { force: true })
    }
  }
  async function list() {
    const files = (await readdir(dir).catch(() => [])).filter((f) => name.test(f))
    const rows = await Promise.all(
      files.map(async (file) => {
        const path = join(dir, file)
        const { size: bytes, mtimeMs } = await stat(path)
        const kind = name.exec(file)[2]
        try {
          const db = new DatabaseSync(path, { readOnly: true })
          try {
            // The filename and size used for retention come from this
            // directory, never from fields inside a backup.
            const v = JSON.parse(db.prepare("SELECT v FROM records WHERE k='backup-info'").get().v)
            check(
              v.kind === kind &&
                typeof v.version === 'string' &&
                /^\d+\.\d+\.\d+$/.test(v.version) &&
                [v.at, v.rooms, v.messages].every((n) => Number.isSafeInteger(n) && n >= 0),
            )
            return { file, bytes, kind, at: v.at, rooms: v.rooms, messages: v.messages, version: v.version }
          } finally {
            db.close()
          }
        } catch {
          return { file, bytes, at: mtimeMs, kind, damaged: true }
        }
      }),
    )
    return rows.sort((a, b) => b.at - a.at || sequence(b.file) - sequence(a.file))
  }
  async function tidy(protectedFiles) {
    const rows = await list()
    // Both the new safety copy and the selected source must survive the
    // count and disk limits, even if the source is the oldest copy.
    rows.sort((a, b) => Number(protectedFiles.includes(b.file)) - Number(protectedFiles.includes(a.file)))
    const seen = {}
    let total = 0
    for (const [i, row] of rows.entries()) {
      seen[row.kind] = (seen[row.kind] || 0) + 1
      total += row.bytes
      if (seen[row.kind] > keep[row.kind] || (i > 1 && total > maxTotal)) await rm(join(dir, row.file), { force: true })
    }
  }
  // Replace the conversations and settings in one transaction, so a failure
  // leaves everything as it was. What is there now is copied first.
  // `ready` is asked again right before, since copying takes a moment.
  async function restore(file, ready) {
    check(typeof file === 'string' && name.test(file), '请选择一份备份')
    const path = join(dir, file)
    const info = (await list()).find((v) => v.file === file)
    check(info && !info.damaged, '这份备份已不在或已损坏', 404)
    check(!newer(info.version, pkg.version), '这份备份来自更新的版本，请先更新 OK Harness', 409)
    const source = new DatabaseSync(path, { readOnly: true })
    try {
      check(source.prepare('PRAGMA quick_check').get().quick_check === 'ok' && matches(source, info), invalid, 409)
    } finally {
      source.close()
    }
    await make('before', file)
    ready()
    // Ordinary ATTACH would silently create an empty file if the source
    // disappeared while the current state was being copied.
    s.db.prepare('ATTACH DATABASE ? AS saved').run(pathToFileURL(path).href + '?mode=ro')
    try {
      s.tx(() => {
        const saved = JSON.parse(s.db.prepare("SELECT v FROM saved.records WHERE k='backup-info'").get()?.v ?? 'null')
        check(['version', 'at', 'kind', 'rooms', 'messages'].every((key) => saved?.[key] === info[key]), invalid, 409)
        for (const [table, columns] of Object.entries(tables)) {
          const mine = table === 'records' ? ' WHERE NOT ' + local : ''
          // Sessions this app opened stay known, so they never look like the user's.
          s.db.exec(`DELETE FROM main.${table}${mine}${mine && " AND k NOT GLOB 'own-session:*'"}`)
          s.db.exec(`INSERT OR IGNORE INTO main.${table}(${columns}) SELECT ${columns} FROM saved.${table}${mine}`)
        }
        check(matches(s.db, info), invalid, 409)
        // Agent sessions have seen messages that are gone now. They start
        // again from the restored history.
        s.db.exec("DELETE FROM records WHERE k GLOB 'session:*'")
        s.set('data-stamp', uid())
      })
    } finally {
      s.db.exec('DETACH DATABASE saved')
    }
    return info
  }
  async function daily() {
    if (running) return
    try {
      const last = s.get('backup-last')
      if (last?.day === day(now())) return
      const prefs = updatePreferences(s)
      if (last && last.prefs === prefs && last.state === s.get('backup-clean')) return
      if (
        !last &&
        !prefs &&
        !s.db.prepare('SELECT 1 FROM msgs LIMIT 1').get() &&
        !s.db.prepare(`SELECT 1 FROM records WHERE ${backupRecord('k')} LIMIT 1`).get()
      ) return
      await one(() => make('daily'))
    } catch (err) {
      try {
        s.set('backup-issue', { at: now(), message: err.status ? err.message : storageIssue(err) || '自动备份没有成功' })
      } catch {}
    }
  }
  return {
    dir,
    list,
    daily,
    make: () => one(() => make('manual')),
    restore: (file, ready = () => {}) => one(() => restore(file, ready)),
    issue: () => s.get('backup-issue'),
    busy: () => !!running,
    start(first = 45000) {
      timer = setTimeout(function tick() {
        void daily()
        timer = setTimeout(tick, hour).unref()
      }, first).unref()
    },
    stop: () => clearTimeout(timer),
  }
}
