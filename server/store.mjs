import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { windows, windowsPath } from './windows.mjs'
import { homedir } from 'node:os'
import { join } from 'node:path'
export const home = process.env.OKH_HOME || (windows
  ? join(windowsPath(process.env.LOCALAPPDATA) || join(homedir(), 'AppData', 'Local'), 'OK Harness')
  : join(homedir(), 'Library', 'Application Support', 'OK Harness'))
export const uid = randomUUID,
  secret = () => randomBytes(32).toString('base64url'),
  hash = (s) => createHash('sha256').update(s).digest('hex')
export function check(ok, message = '请求无效', status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status })
}
// SQLite could not save: 8 read-only, 10 I/O error, 13 disk full, 14 cannot open,
// 5 and 6 locked, 11 and 26 damaged. Returns what to tell the user.
export function storageIssue(err) {
  if (err?.code !== 'ERR_SQLITE_ERROR') return ''
  const code = err.errcode & 255
  if (code === 13) return '磁盘空间不足，内容暂时存不下。请先腾出空间'
  if ([11, 26].includes(code)) return '本机数据文件可能已损坏，请先备份「OK Harness」数据目录'
  return [5, 6, 8, 10, 14].includes(code) ? '本机数据暂时写不进去，请检查磁盘' : ''
}
export function line(v, max = 200) {
  check(
    typeof v === 'string' && v.trim() && v.length <= max && !v.includes('\0'),
    '内容为空或超过 ' + max + ' 字',
  )
  return v.trim()
}
// A backup puts a clean marker in records. Only the first relevant write
// after that needs to remove it. TEMP triggers cover this connection (web or
// relay), roll back with the write and never enter the database schema.
export const backupRecord = (k) => [
  ...['room', 'trash', 'persona', 'routine', 'task', 'registered', 'reviews', 'detail', 'files', 'blob', 'text', 'undo']
    .map((prefix) => `${k} GLOB '${prefix}:*'`),
  `${k} IN ('notify','limit','usage-settings','usage-prices','data-stamp')`,
].join(' OR ')
const trackChanges = [
  ['msgs', 'insert'],
  ['msgs', 'update'],
  ['msgs', 'delete'],
  // set() uses INSERT OR REPLACE. Compare before replacing an identical value.
  ['records', 'insert', `(${backupRecord('NEW.k')}) AND NOT EXISTS (SELECT 1 FROM records WHERE k=NEW.k AND v=NEW.v)`],
  ['records', 'update', `(OLD.k IS NOT NEW.k OR OLD.v IS NOT NEW.v) AND (${backupRecord('NEW.k')} OR ${backupRecord('OLD.k')})`],
  ['records', 'delete', backupRecord('OLD.k')],
].map(([table, op, when]) =>
  `CREATE TEMP TRIGGER backup_${table}_${op} BEFORE ${op} ON main.${table}
   WHEN EXISTS (SELECT 1 FROM records WHERE k='backup-clean') ${when ? 'AND (' + when + ')' : ''}
   BEGIN DELETE FROM records WHERE k='backup-clean'; END;`,
).join('\n')

export function database(folder = home) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(folder, 'data.sqlite'))
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS records(k text primary key,v text not null);
 CREATE TABLE IF NOT EXISTS msgs(seq integer primary key,room text,author text,body text,at integer,mentions text);
 CREATE INDEX IF NOT EXISTS timeline on msgs(room,seq);
 CREATE TABLE IF NOT EXISTS usage_events(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS receipts(actor text,op text,key text,v text,primary key(actor,op,key));`)
  db.exec(trackChanges)
  // Reuse the two hottest writes, including their compiled trigger programs.
  const put = db.prepare('INSERT OR REPLACE INTO records VALUES (?,?)')
  const addMessage = db.prepare('INSERT INTO msgs(room,author,body,at,mentions) VALUES (?,?,?,?,?)')
  const get = (k) => JSON.parse(db.prepare('SELECT v FROM records WHERE k=?').get(k)?.v ?? 'null')
  const set = (k, v) => {
    put.run(k, JSON.stringify(v))
    return v
  }
  const list = (prefix) =>
    db
      .prepare('SELECT v FROM records WHERE k GLOB ?')
      .all(prefix + '*')
      .map((x) => JSON.parse(x.v))
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const v = fn()
      db.exec('COMMIT')
      return v
    } catch (e) {
      // SQLite has already rolled back after some errors, such as a full disk.
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw e
    }
  }
  const once = (actor, op, key, fn) =>
    tx(() => {
      if (!key) return fn()
      line(key, 200)
      const old = db.prepare('SELECT v FROM receipts WHERE actor=? AND op=? AND key=?').get(actor, op, key)
      if (old) return JSON.parse(old.v)
      const v = fn()
      db.prepare('INSERT INTO receipts VALUES (?,?,?,?)').run(actor, op, key, JSON.stringify(v))
      return v
    })
  const room = (id) => {
    const r = get('room:' + id)
    check(r, '会话不存在', 404)
    return r
  }
  const save = (r) => set('room:' + r.id, { ...r, updated: Date.now() })
  const rooms = () => list('room:').sort((a, b) => b.updated - a.updated)
  const create = ({
    topic,
    members,
    kind = 'meeting',
    host = 'me',
    limit = 6,
    project = '',
    models = {},
    efforts = {},
    auto = false,
  }) => {
    check(
      Array.isArray(members) &&
        members.length &&
        members.length <= 12 &&
        members.every((x) => typeof x === 'string' && /^[a-z0-9:_-]{1,120}$/i.test(x) && x !== 'me'),
      '请选择成员',
    )
    check(host === 'me' || members.includes(host), '主持人须在会议中')
    check(Number.isInteger(limit) && limit >= 1 && limit <= 20, '轮次应为 1 到 20')
    return save({
      id: uid(),
      topic: line(topic),
      kind,
      members: [...new Set(members)],
      host,
      project,
      models,
      efforts,
      auto,
      limit,
      round: 0,
      created: Date.now(),
      state: 'open',
      waiting: {},
      queue: [],
      pin: false,
    })
  }
  const read = (id, since = 0, limit = 1000) =>
    db
      .prepare(
        "SELECT seq,author,body,at,mentions,f.v AS files,d.v AS detail FROM msgs LEFT JOIN records f ON f.k='files:'||seq LEFT JOIN records d ON d.k='detail:'||seq WHERE room=? AND seq>? ORDER BY seq LIMIT ?",
      )
      .all(id, since, limit)
      .map(({ detail, ...m }) => ({
        ...m,
        ...(detail ? JSON.parse(detail) : {}),
        files: m.files ? JSON.parse(m.files) : undefined,
        mentions: JSON.parse(m.mentions),
      }))
  const recent = (id, n = 40) =>
    db
      .prepare(
        "SELECT seq,author,body,f.v AS files,d.v AS detail FROM msgs LEFT JOIN records f ON f.k='files:'||seq LEFT JOIN records d ON d.k='detail:'||seq AND author='me' WHERE room=? ORDER BY seq DESC LIMIT ?",
      )
      .all(id, n)
      .reverse()
      .map(({ detail, ...m }) => ({
        ...m,
        ...(detail ? JSON.parse(detail) : {}),
        files: m.files ? JSON.parse(m.files) : undefined,
      }))
  const post = (r, author, body, mentions = []) => {
    check(r.state !== 'closed', '会议已结束', 409)
    check(author === 'me' || r.members.includes(author), '未受邀', 403)
    check(
      Array.isArray(mentions) && mentions.every((x) => r.members.includes(x) || x === 'me'),
      '点名对象不在会中',
    )
    body = line(body, 60000)
    const m = append(r.id, author, body, mentions)
    delete r.waiting[author]
    save(r)
    return m
  }
  const append = (roomId, author, body, mentions, at = Date.now()) => {
    const seq = addMessage.run(roomId, author, body, at, JSON.stringify(mentions)).lastInsertRowid
    return { seq, author, body, at, mentions }
  }
  const task = (id) => {
    const t = get('task:' + id)
    check(t, '任务不存在', 404)
    return t
  }
  const saveTask = (t) => set('task:' + t.id, { ...t, updated: Date.now() })
  const makeTask = ({ title, spec, target, meetingId = null, owner = 'me', kind = 'relay', draft }) =>
    saveTask({
      id: uid(),
      title: line(title),
      spec: line(spec, 24000),
      target: line(target, 120),
      meetingId,
      owner,
      kind,
      draft,
      state: 'pending',
      created: Date.now(),
    })
  return {
    db,
    folder,
    append,
    get,
    set,
    list,
    tx,
    once,
    room,
    save,
    rooms,
    create,
    read,
    // Newest messages with their full details.
    latest: (id, n) => {
      const from = db.prepare('SELECT seq FROM msgs WHERE room=? ORDER BY seq DESC LIMIT 1 OFFSET ?').get(id, n)
      return read(id, from?.seq || 0, n)
    },
    bodyAt: (id, seq) => db.prepare('SELECT body FROM msgs WHERE room=? AND seq=?').get(id, seq)?.body,
    latestSynthesis: (id) =>
      db.prepare(
        "SELECT seq FROM msgs JOIN records ON k='detail:'||seq WHERE room=? AND json_extract(v,'$.phase')='synthesis' ORDER BY seq DESC LIMIT 1",
      ).get(id)?.seq ?? null,
    recent,
    post,
    task,
    saveTask,
    makeTask,
  }
}
export const external = (id) => id === 'grok' || id === 'claude'
export const stateOf = (r) =>
  r.state === 'open'
    ? r.work?.state === 'running'
      ? 'working'
      : r.active || r.queue.length
      ? 'discussing'
      : Object.keys(r.waiting).length
        ? 'waiting_external'
        : 'open'
    : r.state
export const info = (r) => ({
  id: r.id,
  topic: r.topic,
  members: r.members,
  host: r.host,
  created: r.created,
  ended: r.ended,
  state: stateOf(r),
  summary: r.summary,
})
export function closeRoom(r, summary) {
  Object.assign(r, {
    state: 'closed',
    ended: Date.now(),
    summary,
    queue: [],
    active: null,
    waiting: {},
    auto: false,
  })
  return r
}
