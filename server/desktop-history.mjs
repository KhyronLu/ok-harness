// Read only the workspace index and user-visible transcript. Do not touch
// credential stores, encrypted chats, tool output, model thinking or arbitrary files.
import { activityLog, commandLabel } from './activity.mjs'
import { DatabaseSync } from 'node:sqlite'
import { realpath } from 'node:fs/promises'
import { windows, windowsPath, samePath, pathKey } from './windows.mjs'
import { dir, regular, openFile, jsonLines, fileVersion, claudeSessions } from './history-files.mjs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { check, hash } from './store.mjs'

const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
const identifier = new RegExp('^' + uuid + '$', 'i')
const agyDB = new RegExp('^' + uuid + '\\.db$', 'i')
// Group discussion and team task prompts that OK Harness itself sends through
// the Antigravity CLI begin like this (plan mode adds "/plan "). They are part
// of an OK Harness group chat, not separate conversations of the project.
const ownPrompt = /^(?:\/plan\s+)?你是 [^\n]{1,80}? \([\w:.-]{1,80}\)。/
const claudeIndex = new RegExp('^local_' + uuid + '\\.json$', 'i')
const canonical = (path) =>
  windows ? windowsPath(path) : typeof path === 'string' && isAbsolute(path) && !path.includes('\0') ? resolve(path).normalize('NFC') : ''
const inProject = (root, cwd) => !!root && (samePath(root, cwd) || pathKey(cwd).startsWith(pathKey(root) + sep))
const titleOf = (t, fallback) =>
  ((typeof t === 'string' && t.trim()) || fallback).replace(/[\0\s]+/g, ' ').slice(0, 160)
const visible = (t) => (typeof t === 'string' ? t.replaceAll('\0', '').trim() : '')
// Only decode length-delimited workspace fields in the small protobuf
// metadata blob. Never infer the project by looking for a path in chat text.
function* strings(blob) {
  let i = 0
  function integer() {
    let v = 0
    for (let n = 0; n < 10 && i < blob.length; n++) {
      const b = blob[i++]
      v += (b & 127) * 2 ** (7 * n)
      if (b < 128) return v
    }
    throw Error('invalid varint')
  }
  while (i < blob.length) {
    const tag = integer(),
      field = Math.floor(tag / 8),
      wire = tag % 8
    if (!field) throw Error('invalid field')
    if (wire === 0) {
      integer()
      continue
    }
    const size = wire === 2 ? integer() : wire === 1 ? 8 : wire === 5 ? 4 : -1
    if (size < 0 || size > blob.length - i) throw Error('invalid size')
    if (wire === 2) yield [field, blob.subarray(i, i + size)]
    i += size
  }
}
function uriPath(data) {
  try {
    const url = new URL(Buffer.from(data).toString('utf8'))
    if (url.protocol === 'file:' && !url.host && !url.search && !url.hash)
      return canonical(fileURLToPath(url))
  } catch {}
}
function lastGeneration(db) {
  try {
    const row = db.prepare('SELECT CASE WHEN length(data)<=8388608 THEN data END AS data FROM gen_metadata ORDER BY idx DESC LIMIT 1').get()
    if (!(row?.data instanceof Uint8Array) || row.data.length > 8388608) return
    for (const [field, group] of strings(row.data)) {
      if (field !== 3) continue
      for (const [n, bytes] of strings(group)) {
        if (n !== 28) continue
        const id = Buffer.from(bytes).toString('utf8')
        if (!/^gemini-[a-z0-9-]{1,72}$/.test(id)) continue
        const match = id.match(/^(.+)-(xhigh|high|medium|low|max|none)$/)
        return match ? { model: match[1], effort: match[2] } : { model: id }
      }
    }
  } catch {
    // Model metadata is optional. Older clients still provide usable history.
  }
}
function workspaces(dbPath, metadata) {
  const db = new DatabaseSync(pathToFileURL(dbPath).href + '?immutable=1', {
    readOnly: true,
    allowExtension: false,
  })
  try {
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;')
    const row = db
      .prepare('SELECT data FROM trajectory_metadata_blob WHERE length(data) <= 1048576 LIMIT 1')
      .get()
    if (!(row?.data instanceof Uint8Array)) return []
    const folders = new Set()
    let cwd, hasWorkspace = false
    const projects = []
    for (const [n, data] of strings(row.data)) {
      if (n === 1 || n === 7) hasWorkspace = true
      if (n === 18) projects.push(Buffer.from(data).toString('utf8'))
      if (n === 7) cwd = uriPath(data)
      if (n === 1) for (const [k, v] of strings(data)) if (k === 1) folders.add(uriPath(v))
    }
    if (metadata) Object.assign(metadata, lastGeneration(db))
    // A missing or malformed workspace alone is never proof of a projectless chat.
    if (projects.includes('outside-of-project'))
      return !hasWorkspace && projects.length === 1 ? null : []
    return cwd ? [cwd] : [...folders].filter(Boolean)
  } finally {
    db.close()
  }
}
function agyText(o) {
  if (o.status !== 'DONE') return
  const raw = visible(o.content)
  if (!raw) return
  const at = Date.parse(o.created_at) || 0
  if (o.type === 'USER_INPUT' && o.source === 'USER_EXPLICIT') {
    const m = raw.match(/^<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)
    const text = m
      ? m[1].trim()
      : raw.includes('<ADDITIONAL_METADATA>') || raw.startsWith('<USER_REQUEST>')
        ? ''
        : raw
    if (text) return { author: 'me', body: text, at }
  }
  if (o.type === 'PLANNER_RESPONSE' && o.source === 'MODEL' && !o.tool_calls?.length)
    return { author: 'antigravity', body: raw, at }
}
function limitText(m) {
  if (m.body.length > 60000) m.body = m.body.slice(0, 59980) + '\n…（已节选）'
  return m
}
function matches(m, target) {
  return m && target && m.body === target.body && m.author === target.author && m.at === target.at
}
// A historical tool request without a separate outcome is not a success.
function agySteps(log, row) {
  if (
    row.source !== 'MODEL' ||
    row.type !== 'PLANNER_RESPONSE' ||
    row.status !== 'DONE' ||
    !Array.isArray(row.tool_calls) ||
    !row.tool_calls.length
  )
    return
  log.note(row.content)
  for (const c of row.tool_calls) {
    const kind = {
      run_command: 'execute',
      read_file: 'read',
      edit_file: 'edit',
      write_file: 'edit',
      list_dir: 'read',
      grep_search: 'search',
      search_web: 'search',
      find_by_name: 'search',
    }[c?.name]
    if (typeof kind === 'string')
      log.tool(null, kind, 'unknown', { command: c.args?.CommandLine, path: c.args?.Path })
  }
}
// Only read the latest public generation metadata, never the conversation text.
export async function antigravityModels(home = homedir()) {
  const base = join(home, '.gemini', 'antigravity', 'conversations')
  const records = []
  for (const item of await dir(base)) {
    if (!item.isFile() || !agyDB.test(item.name)) continue
    const path = join(base, item.name)
    const info = await regular(path)
    if (info) records.push({ path, at: info.mtimeMs })
  }
  const found = []
  for (const { path } of records.sort((a,b) => b.at - a.at).slice(0, 48)) {
    try {
      const db = new DatabaseSync(path, { readOnly: true, timeout: 50 })
      try {
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
        const latest = lastGeneration(db)
        if (latest) found.push({ origin: { source: 'antigravity', ...latest } })
      } finally {
        db.close()
      }
    } catch { /* One unavailable conversation does not hide other models. */ }
  }
  return found
}

async function* antigravityRecords(project, home, want, target, follow, since) {
  const root = canonical(project?.path)
  for (const name of ['antigravity', 'antigravity-cli']) {
    if (since && name !== 'antigravity') continue
    const base = join(home, '.gemini', name)
    for (const entry of await dir(join(base, 'conversations'))) {
      if (!entry.isFile() || !agyDB.test(entry.name)) continue
      const uuid = entry.name.slice(0, -3)
      const id = hash('agy:' + name + ':' + uuid)
      if (want && id !== want) continue
      const index = join(base, 'conversations', entry.name)
      try {
        const stat = await regular(index)
        if (!stat || (since && stat.birthtimeMs < since)) continue
        const metadata = {}
        const paths = workspaces(index, want ? metadata : null)
        if (paths === null) {
          // Never expose a projectless chat in project discovery. Reopen only
          // the exact desktop receipt previously bound to this private room.
          if (name !== 'antigravity' || (!since && !(want === id && project?.outside === id &&
              project.id === 'unbound:' + hash('antigravity:' + id)))) continue
        } else if (project && (project.outside || !paths.some((path) => samePath(path, root)))) continue
        const logs = join(base, 'brain', uuid, '.system_generated', 'logs')
        for (const file of ['transcript_full.jsonl', 'transcript.jsonl']) {
          const path = join(logs, file)
          const st = await regular(path)
          if (!st?.size) continue
          const messages = []
          let first,
            log = (target || follow) && activityLog(),
            pending,
            activity
          for await (const row of jsonLines(path)) {
            const m = agyText(row)
            if (!m) {
              if (log) agySteps(log, row)
              continue
            }
            if (log) {
              if (follow) activity = m.author === 'me' ? undefined : log.read(true)
              else if (pending || (m.author !== 'me' && matches(limitText(m), target)))
                activity = log.read(true)
              pending = m.author === 'me' && matches(limitText(m), target)
              log = activityLog()
            }
            if (m.author === 'me' && !first) first = m
            if (want) messages.push(limitText(m))
            else if (first) break
          }
          if (!first) continue
          if (name === 'antigravity-cli' && ownPrompt.test(first.body)) break
          if (since) {
            if (paths === null) yield { id, outside: true, first: first.body }
            else if (paths.length === 1) yield { id, path: paths[0], first: first.body }
            break
          }
          if (!project) {
            for (const path of paths) yield { path, source: 'antigravity', id }
            break
          }
          yield {
            source: 'antigravity',
            agent: 'antigravity',
            ...metadata,
            client: name === 'antigravity-cli' ? 'cli' : undefined,
            id,
            project: project.id,
            title: titleOf(first.body, 'Antigravity 对话'),
            updated: Math.floor(st.mtimeMs),
            archived: false,
            ...(want ? { messages } : {}),
            ...(follow
              ? {
                  file: await fileVersion(path, st),
                  native: { app: name, uuid },
                  activity: messages.at(-1)?.author === 'me' ? log.read(true) : activity,
                  // A plain response can be followed by more tool calls in the same turn.
                  trailing: messages.at(-1)?.author !== 'me' ? log.read(true) : undefined,
                }
              : {}),
            ...(target ? { activity: pending ? log.read(true) : activity } : {}),
          }
          break
        }
      } catch {
        continue
      }
    }
  }
}

function claudeText(o) {
  if (
    !['user', 'assistant'].includes(o.type) ||
    o.message?.role !== o.type ||
    o.isSidechain ||
    o.isMeta ||
    o.isCompactSummary ||
    o.isApiErrorMessage ||
    o.isSynthetic ||
    o.toolUseResult ||
    o.message?.model === '<synthetic>'
  )
    return
  const content = o.message.content
  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) return
  const raw = Array.isArray(content)
    ? content
        .filter((b) => b?.type === 'text')
        .map((b) => visible(b.text))
        .join('\n')
    : visible(content)
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '').trim()
  if (
    !text ||
    /^<(?:local-command|command-|task-notification|teammate-message|system-reminder|user-prompt-submit-hook|ide_|bash-)/i.test(
      text,
    ) ||
    /^\[Request interrupted by user/i.test(text)
  )
    return
  return { author: o.type === 'user' ? 'me' : 'claude-history', body: text, at: Date.parse(o.timestamp) || 0 }
}
function claudeSteps(o) {
  if (o.isMeta || o.isSynthetic || o.isApiErrorMessage || o.isCompactSummary) return []
  if (o.type === 'system' && o.subtype === 'compact_boundary') return [{ compact: true }]
  if (o.type !== o.message?.role || !Array.isArray(o.message?.content)) return []
  const steps = []
  for (const b of o.message.content) {
    if (o.type === 'user' && b?.type === 'tool_result' && typeof b.tool_use_id === 'string')
      steps.push({ id: b.tool_use_id, done: b.is_error ? 'failed' : 'completed' })
    if (o.type === 'assistant' && b?.type === 'tool_use' && typeof b.id === 'string') {
      const kind = {
        Bash: 'execute',
        Read: 'read',
        Glob: 'search',
        Grep: 'search',
        Edit: 'edit',
        Write: 'edit',
        WebFetch: 'fetch',
        WebSearch: 'search',
        Task: 'delegate',
        Agent: 'delegate',
      }[b.name]
      steps.push({
        id: b.id,
        kind: typeof kind === 'string' ? kind : 'tool',
        label: kind === 'execute' ? commandLabel(b.input?.command) : undefined,
      })
    }
  }
  return steps
}
async function claudeTranscript(path, session, root, target, cwd) {
  const nodes = new Map()
  let leaf, lastVisible, verified = false, running = false
  for await (const o of jsonLines(path)) {
    if (!identifier.test(o.uuid) || o.isSidechain || !identifier.test(o.sessionId)) continue
    const valid = inProject(root, canonical(o.cwd))
    const message = valid ? claudeText(o) : undefined
    if (cwd && o.sessionId === session && samePath(canonical(o.cwd), cwd)) {
      if (message?.author === 'me') verified = true
      if (o.type === 'assistant') running = o.message?.stop_reason === 'tool_use'
    }
    // A resumed desktop branch can carry ancestor records under older
    // session ids. Only follow the ancestors of this session's own leaf.
    nodes.set(o.uuid, {
      model: valid && o.type === 'assistant' && /^claude-(opus|sonnet|haiku)[a-z0-9.-]{0,40}$/.test(o.message?.model)
        ? o.message.model
        : undefined,
      steps: valid && target ? claudeSteps(o) : [],
      parent: o.parentUuid || o.logicalParentUuid,
      message: message && limitText(message),
    })
    if (message) lastVisible = o.uuid
    if (o.sessionId === session && ['user', 'assistant', 'system', 'progress'].includes(o.type)) leaf = o.uuid
  }
  const chain = []
  const seen = new Set()
  // A just-forked desktop transcript contains only the copied ancestors.
  // The index and exact CLI filename already identify the local fork.
  for (let key = leaf || lastVisible; nodes.has(key) && !seen.has(key);) {
    seen.add(key)
    const node = nodes.get(key)
    if (node.message || node.steps.length) chain.push(node)
    key = node.parent
  }
  const messages = []
  let log = target && activityLog(),
    active = new Map(),
    pending,
    activity
  const model = chain.find((node) => node.model)?.model
  for (const node of chain.reverse()) {
    const m = node.message
    if (m) {
      messages.push(m)
      if (log) {
        if (pending || (m.author !== 'me' && matches(m, target))) activity = log.read(true)
        pending = m.author === 'me' && matches(m, target)
        log = activityLog()
        active.clear()
      }
    }
    for (const step of node.steps) {
      if (step.compact) {
        log.compact(null, true)
        continue
      }
      if (!step.done) active.set(step.id, step)
      const entry = active.get(step.id)
      if (entry) {
        log.tool(entry.id, entry.kind, step.done || 'running', {}, undefined, entry.label)
        if (step.done) active.delete(step.id)
      }
    }
  }
  return {
    messages,
    ...(model ? { model } : {}),
    ...(target ? { activity: pending ? log.read(true) : activity } : {}),
    ...(cwd ? { file: await fileVersion(path), native: verified ? { session, cwd, running } : undefined } : {}),
  }
}
const claudeFolder = (cwd) => cwd.replace(/[^a-zA-Z0-9-]/g, '-')
const matchesFolder = (cwd, name) => windows
  ? name.toLowerCase() === claudeFolder(cwd).toLowerCase()
  : name === claudeFolder(cwd)
async function* claudeRecords(project, home, want, archived, target, follow) {
  const desktop = new Set()
  const root = canonical(project?.path)
  const sessions = claudeSessions(home)
  for (const org of await dir(sessions)) {
    if (!org.isDirectory() || !identifier.test(org.name)) continue
    for (const account of await dir(join(sessions, org.name))) {
      if (!account.isDirectory() || !identifier.test(account.name)) continue
      const base = join(sessions, org.name, account.name)
      for (const entry of await dir(base)) {
        if (!entry.isFile() || !claudeIndex.test(entry.name)) continue
        const path = join(base, entry.name)
        const id = hash('desktop:' + entry.name)
        try {
          const st = await regular(path)
          if (!st || st.size > 4 * 1024 * 1024) continue
          const f = await openFile(path)
          let o
          try {
            o = JSON.parse(await f.readFile('utf8'))
          } finally {
            await f.close()
          }
          if (identifier.test(o.cliSessionId)) desktop.add(o.cliSessionId)
          if (want && id !== want) continue
          const cwd = canonical(o.cwd)
          const origin = canonical(o.originCwd)
          if (
            !cwd ||
            o.sessionId !== entry.name.slice(0, -5) ||
            !identifier.test(o.cliSessionId) ||
            (archived !== undefined && !!o.isArchived !== archived) ||
            (project && !(samePath(cwd, root) || (samePath(origin, root) && inProject(root, cwd))))
          )
            continue
          const file = join(home, '.claude', 'projects', claudeFolder(o.cwd), o.cliSessionId + '.jsonl')
          const transcript = await regular(file)
          if (!transcript?.size) continue
          if (!project) {
            yield {
              source: 'claude',
              id,
              path: inProject(origin, cwd) ? origin : cwd,
              archived: !!o.isArchived,
            }
            continue
          }
          const record = {
            source: 'claude',
            agent: 'claude-history',
            project: project.id,
            id,
            title: titleOf(o.title, 'Claude Desktop 对话'),
            updated: Number(o.lastActivityAt) || Math.floor(transcript.mtimeMs),
            archived,
          }
          if (want) Object.assign(record, await claudeTranscript(file, o.cliSessionId, root, target, follow && cwd))
          yield record
        } catch {
          continue
        }
      }
    }
  }
  // Native Claude Code sessions do not always have a Desktop index.
  // Never resurrect archived Desktop entries or traverse subagent folders.
  if (archived === true) return
  const projects = join(home, '.claude', 'projects')
  for (const folder of await dir(projects)) {
    if (!folder.isDirectory() || (project && !matchesFolder(root, folder.name))) continue
    const base = join(projects, folder.name)
    for (const entry of await dir(base)) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const session = entry.name.slice(0, -6)
      if (!identifier.test(session) || desktop.has(session)) continue
      const id = hash('cli:' + session)
      if (want && want !== id) continue
      const path = join(base, entry.name)
      try {
        const st = await regular(path)
        if (!st?.size) continue
        for await (const row of jsonLines(path)) {
          if (row.sessionId !== session || !identifier.test(row.uuid) || row.type !== 'user') continue
          const first = claudeText(row)
          if (!first) continue
          const cwd = canonical(row.cwd)
          if (!cwd || !matchesFolder(cwd, folder.name) || (project && !samePath(root, cwd))) break
          if (!project) yield { path: cwd, source: 'claude', id }
          else {
            const record = {
              source: 'claude',
              agent: 'claude-history',
              project: project.id,
              client: 'cli',
              id,
              title: titleOf(first.body, 'Claude Code 对话'),
              updated: Math.floor(st.mtimeMs),
              archived: false,
            }
            if (want) Object.assign(record, await claudeTranscript(path, session, root, target, follow && cwd))
            yield record
          }
          break
        }
      } catch {
        /* missing, unreadable or incomplete record */
      }
    }
  }
}

export async function desktopIndex(source, archives, home = homedir()) {
  const base = await realpath(home)
  const rows = await Array.fromAsync(
    source === 'claude'
      ? claudeRecords(null, base, null, archives ? undefined : false)
      : antigravityRecords(null, base),
  )
  return { rows }
}

async function* desktopRecords(source, project, archived, want, home, target, follow) {
  const root = canonical(project?.path)
  if (!root || root === sep) return
  const base = await realpath(home)
  if (source === 'claude') yield* claudeRecords(project, base, want, archived, target, follow)
  if (source === 'antigravity' && !archived) yield* antigravityRecords(project, base, want, target, follow)
}
export async function listDesktop(source, project, archived = false, home = homedir()) {
  return Array.fromAsync(desktopRecords(source, project, archived, undefined, home))
}
export async function readDesktop(source, project, id, archived = false, home = homedir(), follow) {
  for await (const record of desktopRecords(source, project, archived, id, home, undefined, follow)) {
    check(record.messages?.length, '没有可读取的用户消息和回复，请回到原应用确认同步状态', 404)
    return record
  }
  check(false, '未找到属于当前项目的历史记录，请刷新项目', 404)
}

export async function desktopActivity(project, origin, target, home = homedir()) {
  for await (const record of desktopRecords(
    origin.source,
    project,
    origin.archived,
    origin.id,
    home,
    target,
  )) {
    check(record.messages.filter((m) => matches(m, target)).length === 1, '没有匹配的原消息，请刷新项目', 404)
    return record.activity || { steps: [] }
  }
  check(false, '无法读取原会话，请刷新项目', 404)
}

export async function recentAntigravity(since, home = homedir()) {
  return Array.fromAsync(antigravityRecords(null, home, null, null, null, since))
}
