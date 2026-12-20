import { mkdir, realpath, stat, access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, isAbsolute, parse, basename } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { base, orca } from './orca.mjs'
import { cleanEnv, command } from './runtime.mjs'
import { windows, windowsFolder, windowsPath, samePath, pathKey } from './windows.mjs'
import { check, line, hash } from './store.mjs'
import { codexThreads, readCodex } from './codex-history.mjs'
import { listDesktop, readDesktop } from './desktop-history.mjs'
import { agentThreads, readAgent } from './agent-history.mjs'
const readers = {
  workbuddy: (...args) => readAgent('workbuddy', ...args),
  dsh: (...args) => readAgent('dsh', ...args),
  codex: readCodex,
  orca: readOrca,
  antigravity: (...args) => readDesktop('antigravity', ...args),
  claude: (...args) => readDesktop('claude', ...args),
}
const exec = promisify(execFile)
const defaultRoot = join(homedir(), 'Documents', 'Codex')
export async function pickFolder() {
  if (windows) return windowsFolder(cleanEnv()).catch(() => check(false, '请选择本机文件夹，或粘贴完整路径'))
  check(process.platform === 'darwin', '请粘贴文件夹的绝对路径')
  const selected = await exec(
    '/usr/bin/osascript',
    ['-e', 'POSIX path of (choose folder with prompt "选择项目文件夹")'],
    { timeout: 90000 },
  ).catch(() => null)
  return { path: selected?.stdout.trim().replace(/\/$/, '') || '' }
}
async function folder(input) {
  const raw = line(input, 4000)
  const path = windows
    ? windowsPath(raw.replace(/^~[\\/]/, homedir() + '\\'))
    : raw.replace(/^~\//, homedir() + '/')
  check(isAbsolute(path) && !/[\r\n]/.test(path), '请填写文件夹的完整路径')
  const actual = await realpath(path).catch(() => null)
  check(actual && (await stat(actual)).isDirectory(), '文件夹不存在或无权访问')
  check(!samePath(actual, parse(actual).root), '请选择具体的项目目录')
  return actual
}
const git = async (cwd, ...args) => {
  const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !k.startsWith('GIT_')))
  return exec(...command('git', ['-c', 'core.hooksPath=/dev/null', ...args]), { env, cwd, timeout: 20000, windowsHide: true })
}
export async function registerProject(input, register = orca) {
  check(['create', 'import'].includes(input.mode))
  let path, kind
  if (input.mode === 'create') {
    const name = line(input.name, 100)
    check(
      !/[\x00-\x1f/\\:]/.test(name) && !name.startsWith('.') && !name.startsWith('-'),
      '请用普通文件夹名称，不能包含路径',
    )
    if (!input.path) await mkdir(defaultRoot, { recursive: true, mode: 0o700 })
    const parent = await folder(input.path || defaultRoot)
    path = join(parent, name)
    if (windows) check(windowsPath(path), '此文件夹名称在 Windows 中不可用')
    await mkdir(path, { mode: 0o700 }).catch((e) =>
      check(
        false,
        e.code === 'EEXIST'
          ? '同名文件夹已存在，可切换到「添加已有项目」'
          : '无法在这里创建文件夹，请检查权限',
      ),
    )
    try {
      await git(path, 'init', '-b', 'main', '--template=')
      await git(
        path,
        '-c',
        'user.name=OK Harness',
        '-c',
        'user.email=harness@localhost',
        'commit',
        '--no-gpg-sign',
        '--allow-empty',
        '-m',
        'Initialize project',
      )
    } catch {
      check(false, '文件夹已创建，Git 初始化未完成，请检查 Git 后添加已有项目')
    }
    kind = 'git'
  } else {
    path = await folder(input.path)
    check(!samePath(path, homedir()), '请选择具体的项目目录')
    const hasGit = await access(join(path, '.git')).then(
      () => true,
      () => false,
    )
    kind = hasGit ? 'git' : 'folder'
  }
  if (!register) return path
  try {
    await register('repo', 'add', '--path', path, '--kind', kind)
  } catch {
    check(
      false,
      (input.mode === 'create' ? '本地已创建，' : '') +
        'Orca 添加失败，请检查 Orca 与目录权限，或刷新已有项目',
      502,
    )
  }
  return path
}
// Only keep explicitly registered folders and Orca's last successful catalog.
// A missing or replaced root must never silently point an agent at another folder.
export async function identity(path) {
  if (windows) check(windowsPath(path), '仅支持本机项目目录')
  const full = await realpath(path)
  const info = await stat(full, { bigint: true })
  check(info.isDirectory() && !samePath(full, homedir()) && !samePath(full, parse(full).root) && (!windows || windowsPath(full)), '项目目录不可用')
  return [full, String(info.dev), String(info.ino)]
}
function projectRecord(s, p) {
  if (p.id?.startsWith('unbound:')) return s.get('client-root:' + p.id)
  return s.get('registered:' + p.id) || s.get('last-projects')?.find((x) => x.linked.id === p.id)
}
// Bind a team confirmation to the catalog entry, including the directory's
// device and inode. verifyProject additionally checks the live filesystem.
export function projectKey(s, p) {
  return p?.path && hash(JSON.stringify([p.id, p.path, projectRecord(s, p)?.identity]))
}
export async function verifyProject(s, p) {
  check(p?.path, '此项目已离线，请刷新')
  const record = projectRecord(s, p)
  if (!p.localOnly && !record) return p.path
  const current = await identity(p.path).catch(() => null)
  check(
    record && current && current.every((v, i) => v === record.identity[i]),
    '项目目录已移动或被替换，请重新确认后再使用',
  )
  return current[0]
}
export function localRecord(path, identity) {
  const id = 'folder:' + hash(pathKey(path)).slice(0, 24)
  const linked = { id, repo: id, path, name: basename(path), folder: true, main: true, localOnly: true }
  return { linked, identity }
}
export async function rememberLocal(s, path) {
  const record = localRecord(path, await identity(path))
  s.set('registered:' + record.linked.id, record)
  return record.linked
}
// A cached identity is only for listing projects. Reads and execution must
// still run verifyProject against the live directory before using it.
export function protectedProject(path, home = homedir()) {
  if (typeof path !== 'string') return false
  return ['Documents', 'Desktop', 'Downloads'].some((name) => {
    const root = join(home, name)
    return path === root || path.startsWith(root + '/')
  })
}
// Sidebar titles come from local agent indexes keyed by the registered path.
// Never use this shortcut for importing, following or running a conversation.
export function cachedProjectIndex(s, p) {
  const record = projectRecord(s, p)
  return protectedProject(p.path) && record?.linked.path === p.path && !!record.identity
}
export async function projectCatalog(s, data, defer = () => false) {
  const previous = new Map((s.get('last-projects') || []).map((r) => [r.linked.id, r]))
  const cached = (p, record) => defer(p.path) && record?.linked.path === p.path && record.identity
  if (data.online) {
    const rows = await Promise.all(
      data.projects.map(async (p) => {
        const root = cached(p, previous.get(p.id)) || (await identity(p.path).catch(() => null))
        return root ? { linked: p, identity: root } : null
      }),
    )
    s.set('last-projects', rows.filter(Boolean))
  }
  const projects = data.online ? [...data.projects] : []
  const records = [...(!data.online ? s.get('last-projects') || [] : []), ...s.list('registered:')]
  const verified = await Promise.all(
    records.map(async (record) => {
      const { linked, identity: expected } = record
      const current = cached(linked, record) || (await identity(linked.path).catch(() => null))
      if (!current || !current.every((v, i) => v === expected[i])) return null
      return { ...linked, localOnly: true, branch: '' }
    }),
  )
  for (const p of verified.filter(Boolean)) {
    const native = projects.find((w) => samePath(w.path, p.path))
    if (!native) projects.push(p)
    else if (native.id !== p.id) projects.push({ ...p, repo: native.repo, main: false, alias: true })
  }
  return projects
}
export function orcaRow(a, project) {
  if (
    !a.orcaSessionId ||
    a.kind !== 'chat' ||
    !base.includes(a.agent) ||
    a.hostId !== 'local' ||
    a.worktreeId !== project.id
  )
    return null
  return {
    source: 'orca',
    id: a.orcaSessionId,
    agent: a.agent,
    project: project.id,
    title: (a.title || a.agent + ' 对话').trim().slice(0, 160),
    updated: a.updatedAt,
    active: a.state !== 'done',
  }
}
async function orcaThreads(project) {
  const { agents } = await orca('agent', 'list', '--worktree', 'id:' + project.id)
  return agents.map((a) => orcaRow(a, project)).filter(Boolean)
}
export async function threads(project, cursor, archived = false, recent = false) {
  if (cursor) line(cursor, 2048)
  const [desktop, native, agy, claude, dsh, buddy] = await Promise.allSettled([
    codexThreads(project, cursor, archived),
    recent || cursor || archived || project.localOnly ? [] : orcaThreads(project),
    cursor || archived ? [] : listDesktop('antigravity', project),
    recent || cursor ? [] : listDesktop('claude', project, archived),
    recent || cursor ? [] : agentThreads('dsh', project, archived),
    recent || cursor ? [] : agentThreads('workbuddy', project, archived),
  ])
  return {
    items: [
      ...(desktop.value?.items || []),
      ...(native.value || []),
      ...(agy.value || []),
      ...(claude.value || []),
      ...(dsh.value || []),
      ...(buddy.value || []),
    ].sort((a, b) => b.updated - a.updated),
    cursor: desktop.value?.cursor,
    unavailable: [
      ...(desktop.status === 'rejected' ? ['Codex'] : []),
      ...(native.status === 'rejected' ? ['Orca'] : []),
      ...(agy.status === 'rejected' ? ['Antigravity'] : []),
      ...(claude.status === 'rejected' ? ['Claude'] : []),
      ...(dsh.status === 'rejected' ? ['DeepSeek'] : []),
      ...(buddy.status === 'rejected' ? ['WorkBuddy'] : []),
    ],
  }
}
export async function checkSession(project, id, agent) {
  const { places } = await orca('agent', 'show', 'orca_session_id:' + id)
  const match = places.length === 1 && orcaRow(places[0], project)
  check(match && match.agent === agent && match.id === id, '原 Orca 对话已关闭或不在当前工作树中，请刷新项目')
  check(!match.active, '原 Orca 对话正在工作或等待处理，请先到原窗口确认', 409)
  return match
}
async function readOrca(project, id) {
  const match = (await orcaThreads(project)).find((t) => t.id === id)
  check(match, '这条对话不属于当前项目', 404)
  const data = await orca('agent', 'read', 'orca_session_id:' + id, '--limit', '100')
  check(data.orcaSessionId === id && data.agent === match.agent && data.kind === 'chat')
  const messages = data.entries
    .filter((m) => m.kind === 'message' && ['user', 'assistant'].includes(m.role) && m.text?.trim())
    .map((m) => ({
      author: m.role === 'user' ? 'me' : match.agent,
      body: m.text.trim().slice(0, 60000),
      at: match.updated,
    }))
  return { ...match, messages, limited: data.limited }
}
export async function importHistory(s, project, source, id, read, archived = false, agentInfo, preserve) {
  check(
    typeof source === 'string' &&
      Object.hasOwn(readers, source) &&
      typeof id === 'string' &&
      /^[a-zA-Z0-9-]{8,80}$/.test(id),
  )
  const find = () =>
    s
      .rooms()
      .find(
        (r) =>
          r.project === project.id &&
          !r.origin?.detached &&
          ((r.origin?.source === source && r.origin.id === id) ||
            (source === 'orca' &&
              (Object.values(r.sessions).includes(id) || r.previousSessions?.includes(id)))) &&
          // Older branches may predate the detached flag.
          (source === 'orca' ? !r.mixed : r.origin?.through === (s.recent(r.id, 1)[0]?.seq || 0)),
      )
  const existing = find()
  if (existing && !preserve) return { id: existing.id }
  const record = await (read || readers[source])(project, id, archived)
  if (source !== 'orca') check(record.messages.length, '没有可保存的消息', 404)
  return s.tx(() => {
    const old = find()
    if (preserve) {
      check(
        source !== 'orca' && !archived && old && old.id === preserve.id &&
          !old.handoff && !old.origin.archived && mirror(s, project, old.id).through === preserve.through,
        '会话已变化，请重新检查同步状态',
        409,
      )
      // Keep the old transcript, references, drafts and pins under their original
      // room ID. Creating the replacement mirror is part of the same transaction.
      old.origin.detached = true
      old.independent = true
      old.topic = old.topic.slice(0, 190) + ' · 本地副本'
      s.save(old)
    } else if (old) return { id: old.id }
    const r = s.create({ kind: 'chat', members: [record.agent], project: project.id, topic: record.title })
    if (source === 'orca') r.sessions[record.agent] = id
    const supported = agentInfo?.models?.find((m) => m.id === record.model)
    if (supported) {
      r.models[record.agent] = record.model
      if (supported.efforts?.some((e) => e.value === record.effort)) r.efforts[record.agent] = record.effort
    }
    r.origin = {
      source,
      id,
      client: record.client,
      model: record.model,
      effort: record.effort,
      archived: !!record.archived,
      limited: !!record.limited,
      updated: record.updated,
    }
    if (record.messages[0]?.at) r.created = record.messages[0].at
    for (const m of record.messages) r.delivered = s.append(r.id, m.author, m.body, [], m.at).seq
    r.origin.through = r.delivered || 0
    if (source === 'orca') r.orcaCursor = { session: id, through: r.origin.through }
    s.save(r)
    return { id: r.id }
  })
}

// The native desktop client owns these threads. Pull new turns while this
// room is still a mirror. Never overwrite or reorder the user's local branch.
export function mirror(s, project, id) {
  const source = s.room(id)
  const origin = source.origin
  check(
    project?.id === source.project &&
      project?.path &&
      ['codex', 'antigravity', 'claude', 'dsh', 'workbuddy'].includes(origin?.source),
    '请选择已连接的本机历史',
  )
  check(
    !origin.detached &&
      !source.active &&
      !source.queue.length &&
      !Object.keys(source.sessions).length &&
      (s.recent(id, 1)[0]?.seq || 0) === origin.through,
    '已在此处续写，保留当前分支，未合并原会话',
    409,
  )
  return origin
}

export async function syncHistory(s, project, id, read) {
  const origin = mirror(s, project, id)
  const saved = () => s.db.prepare('SELECT author,body,at FROM msgs WHERE room=? ORDER BY seq').all(id)
  const record = await (read || readers[origin.source])(
    project, origin.id, origin.archived,
    origin.source === 'codex' ? { saved, historyOnly: true } : undefined,
  )
  return s.tx(() => {
    const current = mirror(s, project, id)
    check(
      current.id === origin.id &&
        current.source === origin.source &&
        current.archived === origin.archived &&
        current.through === origin.through,
      '会话已变化，请重试',
      409,
    )
    if (!record.messages) return { added: 0 }
    const now = s.room(id)
    const old = saved()
    // When the Codex page cap rolls forward the original first message
    // may no longer be visible. Require one unambiguous, timestamped suffix.
    if (origin.source === 'codex' && record.limited && old.length && record.messages.length) {
      const first = record.messages[0]
      const anchors = old.filter(
        (m) => m.at && m.at === first.at && m.author === first.author && m.body === first.body,
      )
      if (anchors.length === 1) {
        const start = old.indexOf(anchors[0])
        if (start > 0 && old.length - start >= 2) {
          old.splice(0, start)
          check(
            old.every((m, i) => m.at === record.messages[i]?.at),
            '原记录出现分歧，已保留本地会话',
            409,
          )
        }
      }
    }
    check(
      old.every((m, i) => {
        const next = record.messages[i]
        if (next?.author !== m.author) return false
        // 0.3.0 used to discard "mentioned" attachment headers at import.
        return (
          next.body === m.body ||
          (m.author === 'me' &&
            next.body.startsWith('# Files mentioned by the user:') &&
            next.body.replace(/^# Files mentioned by the user:[\s\S]*?## My request:\s*/, '').trim() ===
              m.body)
        )
      }),
      '原记录出现分歧，已保留本地会话，未覆盖任何消息',
      409,
    )
    const extra = record.messages.slice(old.length)
    if (
      !extra.length &&
      now.origin.limited === !!record.limited &&
      (!record.client || now.origin.client === record.client) &&
      (!record.model || (record.model === now.origin.model && record.effort === now.origin.effort))
    ) return { added: 0 }
    for (const m of extra) now.delivered = s.append(id, m.author, m.body, [], m.at).seq
    now.origin = {
      ...now.origin,
      client: record.client || now.origin.client,
      ...(record.model ? { model: record.model, effort: record.effort } : {}),
      through: now.delivered || 0,
      updated: record.updated,
      limited: !!record.limited,
    }
    s.save(now)
    return { added: extra.length }
  })
}
