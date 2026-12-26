// One-way import of the last Orca catalog. Never execute a provider or mutate
// message rows. The dated SQLite snapshot includes committed WAL pages.
import { join, isAbsolute } from 'node:path'
import { chmodSync } from 'node:fs'
import { identity, localRecord, sameFolder } from './projects.mjs'
import { samePath } from './windows.mjs'
import { check, uid } from './store.mjs'

const marker = 'migration:0.7.15'
const historyLabel = '历史任务（Orca）'
export async function migrate(s) {
  const { db } = s
  if (s.get(marker)) return
  if (
    !db
      .prepare(
        'SELECT 1 FROM records UNION ALL SELECT 1 FROM msgs UNION ALL SELECT 1 FROM usage_events LIMIT 1',
      )
      .get()
  ) {
    s.set(marker, true)
    return
  }
  const backup = join(
    s.folder,
    'data-' + new Date().toISOString().slice(0, 10) + '-0.7.15-' + uid() + '.sqlite',
  )
  db.prepare('VACUUM INTO ?').run(backup)
  chmodSync(backup, 0o600)
  const ids = new Map()
  const registered = new Map()
  for (const row of [...s.list('registered:'), ...(s.get('last-projects') || [])]) {
    const { linked, identity: expected } = row
    check(linked?.id && isAbsolute(linked.path), '旧项目路径无效，已保留数据库备份')
    const current = await identity(linked.path).catch(() => null)
    // Never let a duplicate catalog entry rebind a locally registered directory.
    const record = localRecord(
      linked.path,
      expected || (current && samePath(current[0], linked.path) ? current : null),
    )
    const p = record.linked
    const old = registered.get(p.id)
    p.name = old?.linked.name || linked.name || p.name
    if (old) {
      const both = [old.identity, record.identity]
      const matches =
        both.every((saved) => sameFolder(s, saved, current)) ||
        (both[0] && both[1] && both[0].slice(0, 3).every((v, i) => v === both[1][i]))
      record.identity = matches ? old.identity : null
    }
    if (!sameFolder(s, record.identity, current)) p.offline = true
    ids.set(linked.id, p.id)
    registered.set(p.id, record)
  }
  return s.tx(() => {
    if (s.get(marker)) return
    for (const [id, row] of registered) s.set('registered:' + id, row)
    for (const [old, id] of ids)
      if (old !== id) db.prepare('DELETE FROM records WHERE k=?').run('registered:' + old)
    for (const { k, v } of db
      .prepare(
        "SELECT k,v FROM records WHERE k GLOB 'room:*' OR k GLOB 'routine:*' OR k GLOB 'task:*' OR k GLOB 'run:*' OR k GLOB 'client-root:*'",
      )
      .all()) {
      const r = JSON.parse(v)
      if (!r) continue
      if (ids.has(r.project)) r.project = ids.get(r.project)
      if (k.startsWith('room:')) {
        const imported = r.origin?.source === 'orca'
        if (
          imported ||
          r.orcaCursor ||
          r.orcaSessionId ||
          Object.keys(r.sessions || {}).length ||
          r.previousSessions?.length ||
          s.get('orca-pending:' + r.id)
        ) {
          r.independent = true
          if (imported) delete r.origin
          else if (r.origin) r.origin.detached = true
        }
        if (r.handoff) delete r.handoff.original
        for (const key of [
          'sessions',
          'previousSessions',
          'orcaCursor',
          'orcaSessionId',
          'returnContext',
          'restartContext',
          'switchFrom',
          'batch',
        ])
          delete r[key]
        if (r.usage?.via === 'Orca') r.usage.via = '历史渠道'
      } else if (k.startsWith('run:') || r.kind === 'orca') {
        r.kind = 'history'
        r.historyLabel = historyLabel
      } else if (r.linked) delete r.linked.localOnly
      s.set(k, r)
    }
    db.exec(`UPDATE usage_events SET body=json_set(body,'$.channel','history')
      WHERE json_valid(body) AND json_extract(body,'$.channel')='orca';
      DELETE FROM records WHERE k IN ('disable-orca','last-projects') OR k GLOB 'orca-pending:*';`)
    s.set(marker, true)
    return backup
  })
}
