// Daily copies of the database, and putting one back.
//
// Copies sit next to the database. They undo a mistake or a damaged file, not
// the loss of the disk. Sign-ins, pairings and connector keys are left out.
import { backup, DatabaseSync } from 'node:sqlite'
import { chmod, mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { check, storageIssue, uid } from './store.mjs'
import { newer } from './service.mjs'
import pkg from '../package.json' with { type: 'json' }

const keep = { daily: 7, manual: 5, before: 3 }
const maxTotal = 2 * 1024 ** 3
const spare = 200 * 1024 ** 2
const hour = 60 * 60 * 1000
const name = /^data-(\d{4}-\d{2}-\d{2})(?:-\d{6})?-(daily|manual|before)\.sqlite$/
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

export function backups(s, { now = Date.now, free = async (dir) => { const v = await statfs(dir); return v.bavail * v.bsize } } = {}) {
  const dir = join(s.folder, 'backups')
  let running, timer
  const one = (fn) => {
    check(!running, '正在备份，请稍候', 409)
    running = fn().finally(() => (running = null))
    return running
  }
  // Changes when conversations, members or tasks do, not with every request.
  const mark = () => {
    const m = s.db.prepare('SELECT count(*) AS n, max(seq) AS last FROM msgs').get()
    const r = s.db
      .prepare(
        "SELECT count(*) AS n, sum(length(v)) AS size FROM records WHERE k GLOB 'room:*' OR k GLOB 'trash:*' OR k GLOB 'persona:*' OR k GLOB 'routine:*' OR k GLOB 'task:*' OR k GLOB 'registered:*'",
      )
      .get()
    return [m.n, m.last, r.n, r.size].join(':')
  }
  async function make(kind) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const size = (await stat(join(s.folder, 'data.sqlite'))).size
    check((await free(dir)) > size + spare, '磁盘空间不足，没有备份', 507)
    const at = now()
    const state = mark()
    const temp = join(dir, '.' + uid() + '.tmp')
    try {
      await backup(s.db, temp, { rate: 500 })
      const db = new DatabaseSync(temp)
      let info
      try {
        db.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON')
        db.exec('DELETE FROM records WHERE ' + local)
        info = {
          at,
          kind,
          version: pkg.version,
          rooms: db.prepare("SELECT count(*) AS n FROM records WHERE k GLOB 'room:*' AND json_extract(v,'$.sideOf') IS NULL").get().n,
          messages: db.prepare('SELECT count(*) AS n FROM msgs').get().n,
        }
        db.prepare('INSERT INTO records VALUES (?,?)').run('backup-info', JSON.stringify(info))
        check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', '备份没有通过检查，请再试一次', 500)
      } finally {
        db.close()
      }
      await chmod(temp, 0o600)
      const file = 'data-' + day(at) + (kind === 'daily' ? '' : '-' + clock(at)) + '-' + kind + '.sqlite'
      await rename(temp, join(dir, file))
      s.set('backup-last', { at, day: kind === 'daily' ? day(at) : s.get('backup-last')?.day, state })
      await tidy()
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
        const bytes = (await stat(path)).size
        try {
          const db = new DatabaseSync(path, { readOnly: true })
          try {
            return { file, bytes, ...JSON.parse(db.prepare("SELECT v FROM records WHERE k='backup-info'").get().v) }
          } finally {
            db.close()
          }
        } catch {
          return { file, bytes, at: (await stat(path)).mtimeMs, kind: name.exec(file)[2], damaged: true }
        }
      }),
    )
    return rows.sort((a, b) => b.at - a.at)
  }
  async function tidy() {
    const rows = await list()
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
      check(source.prepare('PRAGMA quick_check').get().quick_check === 'ok', '这份备份没有通过检查，现在的内容没有改动', 409)
    } finally {
      source.close()
    }
    await make('before')
    ready()
    s.db.prepare('ATTACH DATABASE ? AS saved').run(path)
    try {
      s.tx(() => {
        for (const [table, columns] of Object.entries(tables)) {
          const mine = table === 'records' ? ' WHERE NOT ' + local : ''
          // Sessions this app opened stay known, so they never look like the user's.
          s.db.exec(`DELETE FROM main.${table}${mine}${mine && " AND k NOT GLOB 'own-session:*'"}`)
          s.db.exec(`INSERT OR IGNORE INTO main.${table}(${columns}) SELECT ${columns} FROM saved.${table}${mine}`)
        }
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
    if (running || !s.db.prepare('SELECT 1 FROM msgs LIMIT 1').get()) return
    const last = s.get('backup-last')
    if (last?.day === day(now()) || (last && last.state === mark())) return
    try {
      await one(() => make('daily'))
      if (s.get('backup-issue')) s.set('backup-issue', null)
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
