// Local, read-only project chats. Neither reader starts an agent or resumes
// a session. Only explicit user text and public assistant text are retained.
import { windows, windowsPath, samePath } from './windows.mjs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdDecompressSync } from 'node:zlib'
import { StringDecoder } from 'node:string_decoder'
import { setImmediate } from 'node:timers/promises'
import { dir, regular, openFile, jsonLines, fileVersion } from './history-files.mjs'
import { check, hash } from './store.mjs'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const absolute = (p) => windows ? !!windowsPath(p) : typeof p === 'string' && isAbsolute(p) && !/[\0\r\n]/.test(p) && resolve(p) === p
function message(author, content, type, at) {
  if (!Array.isArray(content)) return
  const body = content
    .filter((b) => b?.type === type && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
    .slice(0, 60000)
  if (body) return { author, body, at: Number(at) || 0 }
}

// v4 stores concatenated Zstandard frames. Node stops at the first frame.
// Bound both decoded size and number of records, and yield during long reads.
async function* frames(file, size) {
  const handle = await openFile(file)
  try {
    const decoder = new StringDecoder('utf8')
    const block = 256 * 1024
    let span = block,
      offset = 0,
      total = 0,
      pending = '',
      count = 0
    while (offset < size) {
      const chunk = Buffer.alloc(Math.min(size - offset, span))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset)
      if (!bytesRead) throw Error()
      const input = chunk.subarray(0, bytesRead)
      let pos = 0
      while (pos < bytesRead) {
        let result
        try {
          result = zstdDecompressSync(input.subarray(pos), { info: true, maxOutputLength: 8 * 1024 * 1024 })
        } catch (error) {
          if (offset + bytesRead >= size || (!pos && span >= 8 * 1024 * 1024)) throw error
          if (!pos) span *= 2
          break
        }
        if (!result.engine.bytesWritten || ++count > 50000) throw Error()
        span = block
        pos += result.engine.bytesWritten
        total += result.buffer.length
        if (total > 128 * 1024 * 1024) throw Error()
        const lines = (pending + decoder.write(result.buffer)).split('\n')
        pending = lines.pop()
        if (pending.length > 8 * 1024 * 1024) throw Error()
        for (const line of lines) if (line) yield JSON.parse(line)
        if (count % 50 === 0) await setImmediate()
      }
      offset += pos
    }
    pending += decoder.end()
    if (pending) yield JSON.parse(pending)
  } finally {
    await handle.close()
  }
}

async function* deepseek(home, project, want, follow) {
  const base = join(home, '.dsh', 'sessions')
  for (const folder of await dir(base)) {
    if (!folder.isDirectory()) continue
    const parent = join(base, folder.name)
    for (const item of await dir(parent)) {
      if (!item.isDirectory() || !uuid.test(item.name.replace(/^session-/, ''))) continue
      const id = hash('dsh:' + item.name)
      if (want && want !== id) continue
      const file = join(parent, item.name, 'session.v4.jsonl.zstd')
      const st = await regular(file)
      if (!st?.size) continue
      const messages = []
      let path
      try {
        for await (const row of frames(file, st.size)) {
          if (!path) {
            if (
              row.type !== 'session' ||
              row.version !== 4 ||
              row.id !== item.name ||
              row.delegationDepth !== 0 ||
              row.isSeeded ||
              !absolute(row.cwd) ||
              (project && !samePath(row.cwd, project.path))
            )
              break
            path = row.cwd
            continue
          }
          if (row.surfaceOp !== 'append') continue
          const user = row.type === 'user/message'
          const m = user ? row.data : row.type === 'assistant/message' ? row.data?.message : null
          if (
            user
              ? m?.source?.kind !== 'user' || m.role !== 'user'
              : m?.source?.kind !== 'model' || m.role !== 'assistant' || !messages.length
          )
            continue
          const turn = message(user ? 'me' : 'dsh', m.content, 'text', row.time)
          if (!turn) continue
          if (!messages.length && /^(?:\/plan\s+)?你是 [^\n]{1,80}? \([\w:.-]{1,80}\)。/.test(turn.body))
            break
          messages.push(turn)
          if (!want) break
        }
        if (!messages.length) continue
        yield project
          ? {
              source: 'dsh',
              agent: 'dsh',
              project: project.id,
              id,
              title: messages[0].body.replace(/\s+/g, ' ').slice(0, 160),
              updated: Math.floor(st.mtimeMs),
              ...(want ? { messages } : {}),
              ...(follow ? { native: { session: item.name }, file: await fileVersion(file, st) } : {}),
            }
          : { source: 'dsh', id, path }
      } catch {
        /* incomplete or unsupported local session */
      }
    }
  }
}

async function* workbuddy(home, project, want, archived) {
  const base = join(home, '.workbuddy')
  const file = join(base, 'workbuddy.db')
  if (!(await regular(file))) return
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
  let rows
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;')
    rows = db
      .prepare(
        `SELECT id,cwd,status,custom_title,title,last_activity_at FROM sessions
      WHERE deleted_at IS NULL AND is_playground=0 AND coalesce(is_background_automation,0)=0
      AND visibility IS NULL AND status NOT IN ('deleted','hidden')
      AND (? IS NULL OR cwd=?)`,
      )
      .all(windows ? null : project?.path ?? null, project?.path ?? null)
  } finally {
    db.close()
  }
  for (const row of rows) {
    if (!uuid.test(row.id) || !absolute(row.cwd) || (project && !samePath(row.cwd, project.path))) continue
    const hidden = row.status === 'archived'
    if (archived !== undefined && hidden !== archived) continue
    const id = hash('workbuddy:' + row.id)
    if (want && want !== id) continue
    const folder = windows ? windowsPath(row.cwd).replace(/[:\\/]/g, '-') : row.cwd.slice(1).replaceAll('/', '-')
    const log = join(base, 'projects', folder, row.id + '.jsonl')
    const st = await regular(log)
    if (!st?.size) continue
    if (!project) {
      yield { source: 'workbuddy', path: row.cwd, id, archived: hidden }
      continue
    }
    const record = {
      source: 'workbuddy',
      agent: 'workbuddy',
      project: project.id,
      id,
      archived: hidden,
      title: String(row.custom_title || row.title || 'WorkBuddy 对话')
        .trim()
        .slice(0, 160),
      updated: Number(row.last_activity_at) || Math.floor(st.mtimeMs),
    }
    if (want) {
      record.messages = []
      for await (const m of jsonLines(log)) {
        if (
          m.type !== 'message' ||
          !samePath(m.cwd, row.cwd) ||
          m.sessionId !== row.id ||
          !['user', 'assistant'].includes(m.role)
        )
          continue
        const user = m.role === 'user'
        const turn = message(
          user ? 'me' : 'workbuddy',
          m.content,
          user ? 'input_text' : 'output_text',
          m.timestamp,
        )
        if (turn) record.messages.push(turn)
      }
    }
    yield record
  }
}

export async function agentIndex(source, archives, home = homedir()) {
  return {
    rows: await Array.fromAsync(
      source === 'dsh' ? deepseek(home) : workbuddy(home, null, null, archives ? undefined : false),
    ),
  }
}
export async function agentThreads(source, project, archived = false, home = homedir()) {
  if (source === 'dsh' && archived) return []
  return Array.fromAsync(
    source === 'dsh' ? deepseek(home, project) : workbuddy(home, project, null, archived),
  )
}
export async function readAgent(source, project, id, archived = false, home = homedir(), follow) {
  check(source !== 'dsh' || !archived)
  const records = source === 'dsh' ? deepseek(home, project, id, follow) : workbuddy(home, project, id, archived)
  for await (const record of records) {
    check(
      record.messages.some((m) => m.author === 'me'),
      '没有可读取的用户消息',
      404,
    )
    return record
  }
  check(false, '没有找到此项目的原会话，请刷新', 404)
}
