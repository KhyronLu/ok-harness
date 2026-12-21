// Read the local desktop projection only. Never write to Codex databases,
// attach to a running app server or send prompts through a history reader.
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { windows, localPath, pathKey, samePath } from './windows.mjs'
import { check } from './store.mjs'

const root = join(homedir(), '.codex')
function file(dir, name) {
  const path = join(dir, name)
  check(samePath(realpathSync.native(path), path) && statSync(path).isFile(), 'Codex 记录路径异常')
  return path
}
function reader(dir, name) {
  const db = new DatabaseSync(file(dir, name), { readOnly: true, timeout: 500 })
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
  return db
}

export function cachedCodexModels(dir = root) {
  try {
    const path = file(dir, 'models_cache.json')
    if (statSync(path).size > 8e6) return []
    return JSON.parse(readFileSync(path, 'utf8'))
      .models.filter((m) => m.visibility === 'list' && /^gpt-[a-z0-9.-]{1,72}$/.test(m.slug))
      .map((m) => ({
        id: m.slug,
        label: m.display_name || m.slug,
        defaultEffort: m.default_reasoning_level,
        efforts: (m.supported_reasoning_levels || []).map(({ effort }) => ({ value: effort, label: effort })),
      }))
  } catch {
    return []
  }
}

const columns = `id, cwd, name, substr(title,1,300) as preview, source, model, reasoning_effort as reasoningEffort,
  created_at as createdAt, updated_at as updatedAt, history_mode as historyMode`
const visible = `attached_thread_parent_id is null
  and archived=? and coalesce(model,'') not like '%claude%' and coalesce(model,'') not like '%anthropic%'`
// SQLite's NOCASE does not cover drive prefixes, separators or non-ASCII folders.
function workspace(db, project) {
  if (!windows) return ['cwd=?', project.path]
  check(pathKey(project.path), '无法核对项目')
  db.function('okh_path', { deterministic: true }, (path) => pathKey(path))
  return ['okh_path(cwd)=?', pathKey(project.path)]
}

export function desktopIndexAvailable(dir = root) {
  try {
    return !!file(dir, 'state_5.sqlite')
  } catch {
    return false
  }
}

export function desktopCodexIndex(archives, dir = root, includeCLI = false) {
  const db = reader(dir, 'state_5.sqlite')
  try {
    const predicate = includeCLI ? "source in ('vscode','appServer','cli')" : "source in ('vscode','appServer') and history_mode='paginated'"
    const rows = db.prepare(`select id, cwd, archived from threads where ${predicate}
      and attached_thread_parent_id is null and archived<=? and coalesce(model,'') not like '%claude%'
      and coalesce(model,'') not like '%anthropic%' order by updated_at desc limit 30001`).all(archives ? 1 : 0)
    return {
      rows: rows.slice(0, 30000).flatMap(({ cwd, id, archived }) => {
        const path = localPath(cwd)
        return path ? [{ path, id, archived: !!archived, source: 'codex' }] : []
      }),
      partial: rows.length > 30000,
    }
  } finally {
    db.close()
  }
}

const eligible = `source in ('vscode','appServer') and ${visible}`

// A missing, moved or unsupported desktop record is never a CLI record.
export function indexedCLIThread(project, id, dir = root, archived = false) {
  const db = reader(dir, 'state_5.sqlite')
  try {
    const [condition, key] = workspace(db, project)
    return !!db.prepare(`select 1 from threads where source='cli' and ${visible} and id=? and ${condition}`)
      .get(archived ? 1 : 0, id, key)
  } finally {
    db.close()
  }
}

export function recentCodex(since, dir = root) {
  const db = reader(dir, 'state_5.sqlite')
  try {
    return db
      .prepare(
        `select id, cwd as path from threads where ${eligible}
        and created_at >= ? order by created_at desc limit 20`,
      )
      .all(0, Math.floor(since / 1000))
      .flatMap(({ id, path }) => localPath(path) ? [{ id, path: localPath(path) }] : [])
  } finally {
    db.close()
  }
}
// Listing may also show CLI and legacy conversations when their reader is
// installed. The stricter desktop-only predicate still governs every write.
export function desktopThreads(project, cursor, dir = root, includeLegacy = false, archived = false) {
  const db = reader(dir, 'state_5.sqlite')
  try {
    const offset = Number(cursor || 0)
    check(Number.isSafeInteger(offset) && offset >= 0)
    const filter = includeLegacy
      ? `source in ('vscode','appServer','cli') and ${visible}`
      : `${eligible} and history_mode='paginated'`
    const [condition, key] = workspace(db, project)
    const data = db
      .prepare(
        `select ${columns} from threads where ${filter}
      and ${condition} order by updated_at desc, id desc limit 61 offset ?`,
      )
      .all(archived ? 1 : 0, key, offset)
    return { data: data.slice(0, 60), nextCursor: data.length > 60 ? String(offset + 60) : undefined }
  } finally {
    db.close()
  }
}

// Present just the two read operations used by the shared history decoder.
// The thread, workspace and turn bounds are checked before reading any text.
export function desktopReader(project, id, dir = root, archived = false) {
  const db = reader(dir, 'state_5.sqlite')
  let thread
  try {
    const [condition, key] = workspace(db, project)
    thread = db
      .prepare(`select ${columns} from threads where ${eligible} and id=? and ${condition}`)
      .get(archived ? 1 : 0, id, key)
  } finally {
    db.close()
  }
  if (!thread || thread.historyMode !== 'paginated') return
  return async (read) => {
    const history = reader(dir, 'thread_history_1.sqlite')
    try {
      const turns = history.prepare(`select turn_id as id, status, started_at as startedAt,
        completed_at as completedAt from thread_turns where thread_id=? order by rollout_ordinal desc limit ? offset ?`)
      const messages = history.prepare(`select item_type as type, started_at_ms as startedAtMs,
        case when item_type='functionCallOutput' then json_object('type',item_type,'name',json_extract(item_json,'$.name'),
          'namespace',json_extract(item_json,'$.namespace')) else item_json end as item
        from thread_items where thread_id=? and turn_id=? and item_type in ('userMessage','agentMessage','functionCallOutput')
        and (item_type!='agentMessage' or coalesce(json_extract(item_json,'$.phase'),'final_answer')='final_answer')
        and (item_type!='functionCallOutput' or json_extract(item_json,'$.namespace')='codex_app')
        order by rollout_ordinal`)
      const decode = (row) => ({ ...JSON.parse(row.item), startedAtMs: row.startedAtMs })
      return await read(async (method, params) => {
        if (method === 'thread/list') return { data: [thread] }
        check(params.threadId === id, '原会话已变化')
        const offset = Number(params.cursor || 0),
          n = params.limit
        check(Number.isSafeInteger(offset) && offset >= 0 && Number.isInteger(n) && n > 0 && n <= 150)
        let data
        if (method === 'thread/turns/list') {
          data = turns.all(id, n + 1, offset)
          for (const t of data.slice(0, n)) t.items = messages.all(id, t.id).map(decode)
        } else {
          check(method === 'thread/items/list', '仅支持读取原端公开活动')
          const order = params.sortDirection === 'asc' ? 'asc' : 'desc'
          data = history
            .prepare(
              `select started_at_ms as startedAtMs,
            json_remove(item_json,'$.aggregatedOutput','$.result','$.output') as item from thread_items
            where thread_id=? and turn_id=? and item_type in
            ('userMessage','agentMessage','commandExecution','fileChange','mcpToolCall','webSearch','imageView','contextCompaction')
            order by rollout_ordinal ${order} limit ? offset ?`,
            )
            .all(id, params.turnId, n + 1, offset)
            .map((row) => ({ turnId: params.turnId, item: decode(row) }))
        }
        return { data: data.slice(0, n), nextCursor: data.length > n ? String(offset + n) : null }
      })
    } finally {
      history.close()
    }
  }
}

export function uniqueCodexFolder(path, dir = root) {
  try {
    const db = reader(dir, 'state_5.sqlite')
    try {
      const label = basename(path).toLowerCase()
      const matches = db
        .prepare("select distinct cwd from threads where source in ('vscode','appServer')")
        .all()
        .filter((row) => row.cwd && basename(row.cwd).toLowerCase() === label)
      return matches.length === 1 && samePath(matches[0].cwd, path)
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}
