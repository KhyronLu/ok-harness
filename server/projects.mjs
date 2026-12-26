import { realpathSync, statSync } from 'node:fs'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, isAbsolute, parse, basename, dirname } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { git } from './git.mjs'
import { cleanEnv } from './runtime.mjs'
import { windows, windowsFolder, windowsPath, samePath, pathKey } from './windows.mjs'
import { check, line, hash, uid } from './store.mjs'
import { codexThreads, readCodex } from './codex-history.mjs'
import { listDesktop, readDesktop } from './desktop-history.mjs'
import { agentThreads, readAgent } from './agent-history.mjs'
const readers = {
  workbuddy: (...args) => readAgent('workbuddy', ...args),
  dsh: (...args) => readAgent('dsh', ...args),
  codex: readCodex,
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
export async function registerProject(input) {
  check(['create', 'import'].includes(input.mode))
  let path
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
        e.code === 'EEXIST' ? '同名文件夹已存在，可切换到「添加已有项目」' : '无法在这里创建文件夹，请检查权限',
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
  } else {
    path = await folder(input.path)
    check(!samePath(path, homedir()), '请选择具体的项目目录')
  }
  return path
}
// A missing or replaced root must never silently point an agent at another
// folder: remember its path, disk, folder number and creation time.
const big = { bigint: true }
export async function identity(path) {
  if (windows) check(windowsPath(path), '仅支持本机项目目录')
  const full = await realpath(path)
  return describeFolder(full, await stat(full, big), await stat(dirname(full), big))
}
export function identitySync(path) {
  const full = realpathSync(path)
  return describeFolder(full, statSync(full, big), statSync(dirname(full), big))
}
function describeFolder(full, info, parent) {
  check(
    info.isDirectory() &&
      !samePath(full, homedir()) &&
      !samePath(full, parse(full).root) &&
      (!windows || windowsPath(full)),
    '项目目录不可用',
  )
  // The top folder of a disk has the same number on every disk, and some file
  // systems report no creation time for it. It cannot be told apart that way.
  const born = info.dev === parent.dev && info.birthtimeNs ? String(info.birthtimeNs) : ''
  return [full, String(info.dev), String(info.ino), born]
}
// The disk number only lasts until the next restart, or until the disk is
// connected again. The folder number and creation time stay. Records without a
// creation time are trusted on the disk that also holds our own data, where a
// folder number is never given out twice.
export function sameFolder(s, saved, now) {
  if (!saved || !now || saved[0] !== now[0] || saved[2] !== now[2]) return false
  // A reused folder number is not enough if both creation times are known.
  if (saved[3] && now[3]) return saved[3] === now[3]
  if (saved[1] === now[1]) return true
  if (saved[3]) return false
  return String(statSync(s.folder, big).dev) === now[1]
}
function projectRecord(s, p) {
  if (p.id?.startsWith('unbound:')) return s.get('client-root:' + p.id)
  return s.get('registered:' + p.id)
}
// Bind a team confirmation to the catalog entry. The saved disk number is part
// of it, so an entry keeps its first one. verifyProject checks the live folder.
export function projectKey(s, p) {
  if (!p?.path) return
  const record = projectRecord(s, p)
  const parts = [p.id, p.path, record?.identity?.slice(0, 3)]
  if (record?.linked.generation) parts.push(record.linked.generation)
  return hash(JSON.stringify(parts))
}
const keepNumber = (saved, now) => [...saved.slice(0, 3), now[3]]
export async function verifyProject(s, p) {
  return (await verified(s, p))[0]
}
async function verified(s, p) {
  check(p?.path && !p.offline, '此项目已离线，请刷新', 409)
  const record = projectRecord(s, p)
  const current = await identity(p.path).catch(() => null)
  check(
    record && p.generation === record.linked.generation && sameFolder(s, record.identity, current),
    '项目目录已变化，可能已移动或被替换。请在项目选项中点「检查目录」',
    409,
  )
  return current
}
export function localRecord(path, identity) {
  const id = 'folder:' + hash(pathKey(path)).slice(0, 24)
  const linked = { id, repo: id, path, name: basename(path), folder: true, main: true }
  return { linked, identity }
}
export async function rememberLocal(s, path) {
  const stamp = await identity(path)
  const record = localRecord(stamp[0], stamp)
  const old = s.get('registered:' + record.linked.id)
  if (old) {
    await verifyProject(s, old.linked)
    record.linked = old.linked
    record.identity = keepNumber(old.identity, stamp)
  }
  s.set('registered:' + record.linked.id, record)
  return describe(record.linked)
}

// Check only the path already on file. A replacement needs a second local
// action bound to both the old registration and the exact folder just seen.
export async function checkDirectory(s, p, session, a, onReplace) {
  const key = 'registered:' + p.id
  const saved = s.get(key)
  check(saved && samePath(saved.linked.path, p.path), '请刷新项目列表', 409)
  const current = await identity(p.path).catch(() => null)
  check(current, '找不到原目录或无权访问。请接回磁盘或恢复原路径后重试', 409)
  check(samePath(current[0], p.path), '原路径现在指向其他目录，请先恢复原路径', 409)
  const changed = !sameFolder(s, saved.identity, current)
  const token = hash(JSON.stringify([session, saved, current]))
  if (a.action === 'confirm') {
    check(a.confirm === true, '请确认使用当前目录', 403)
    check(changed && a.token === token, '目录已再次变化，请重新检查', 409)
  } else {
    check(a.action === 'check')
    if (changed) return { token }
  }
  const linked = { ...saved.linked }
  delete linked.offline
  if (changed) linked.generation = uid()
  const stamp = changed ? current : keepNumber(saved.identity, current)
  s.tx(() => {
    check(JSON.stringify(saved) === JSON.stringify(s.get(key)), '项目已变化，请重新检查', 409)
    if (changed) onReplace()
    s.set(key, { linked, identity: stamp })
  })
  return { project: await describe(linked) }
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
  return !p.offline && protectedProject(p.path) && record?.linked.path === p.path && !!record.identity
}
async function describe(p) {
  const root = await git(p.path, 'rev-parse', '--show-toplevel').catch(() => '')
  if (!root || !samePath(await realpath(root).catch(() => ''), p.path)) return p
  const list = await git(p.path, 'worktree', 'list', '--porcelain', '-z').catch(() => '')
  const main = list.split('\0')[0].replace(/^worktree /, '')
  const branch = await git(p.path, 'rev-parse', '--abbrev-ref', 'HEAD').catch(() => '')
  return {
    ...p,
    folder: false,
    branch,
    main: !main || samePath(main, p.path),
    repo: main ? localRecord(main).linked.id : p.id,
  }
}
export async function projectCatalog(s, defer = () => false) {
  const rows = await Promise.all(
    s.list('registered:').map(async ({ linked, identity }) => {
      if (defer(linked.path)) return linked
      const project = { ...linked }
      delete project.offline
      const now = await verified(s, project).catch(() => null)
      if (!now) return { ...project, offline: true }
      // Reconnect a volume that was missing, and add the creation time that
      // 0.8.2 and earlier did not save.
      if ((linked.offline || (now[3] && !identity[3])) &&
          s.get('registered:' + project.id)?.linked.generation === linked.generation)
        s.set('registered:' + project.id, { linked: project, identity: keepNumber(identity, now) })
      return describe(project)
    }),
  )
  const roots = new Set(rows.map((p) => p.id))
  return rows.map((p) => (roots.has(p.repo) ? p : { ...p, repo: p.id, main: true }))
}
export async function threads(project, cursor, archived = false, recent = false) {
  if (cursor) line(cursor, 2048)
  const [desktop, agy, claude, dsh, buddy] = await Promise.allSettled([
    codexThreads(project, cursor, archived),
    cursor || archived ? [] : listDesktop('antigravity', project),
    recent || cursor ? [] : listDesktop('claude', project, archived),
    recent || cursor ? [] : agentThreads('dsh', project, archived),
    recent || cursor ? [] : agentThreads('workbuddy', project, archived),
  ])
  return {
    items: [
      ...(desktop.value?.items || []),
      ...(agy.value || []),
      ...(claude.value || []),
      ...(dsh.value || []),
      ...(buddy.value || []),
    ].sort((a, b) => b.updated - a.updated),
    cursor: desktop.value?.cursor,
    unavailable: [
      ...(desktop.status === 'rejected' ? ['Codex'] : []),
      ...(agy.status === 'rejected' ? ['Antigravity'] : []),
      ...(claude.status === 'rejected' ? ['Claude'] : []),
      ...(dsh.status === 'rejected' ? ['DeepSeek'] : []),
      ...(buddy.status === 'rejected' ? ['WorkBuddy'] : []),
    ],
  }
}
export async function importHistory(s, project, source, id, read, archived = false, agentInfo, preserve, direct = false) {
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
          r.origin?.source === source &&
          r.origin.id === id &&
          r.origin.through === (s.recent(r.id, 1)[0]?.seq || 0),
      )
  const existing = find()
  if (existing && !preserve) return { id: existing.id }
  const record = await (read || readers[source])(project, id, archived)
  check(record.messages.length, '没有可保存的消息', 404)
  return s.tx(() => {
    const old = find()
    // Capture the destination before the old mirror becomes a detached copy.
    const independent = preserve ? !!old?.independent :
      direct && !windows && source === 'antigravity' && record.client !== 'cli'
    if (preserve) {
      check(
        !archived &&
          old &&
          old.id === preserve.id &&
          !old.handoff &&
          !old.origin.archived &&
          mirror(s, project, old.id).through === preserve.through,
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
    const supported = agentInfo?.models?.find((m) => m.id === record.model)
    if (supported) {
      r.models[record.agent] = record.model
      if (supported.efforts?.some((e) => e.value === record.effort)) r.efforts[record.agent] = record.effort
    }
    r.origin = {
      source,
      id,
      client: record.client,
      ...(source === 'codex' && record.client !== 'cli' ? { title: record.title } : {}),
      model: record.model,
      effort: record.effort,
      archived: !!record.archived,
      limited: !!record.limited,
      updated: record.updated,
    }
    if (independent) r.independent = true
    if (preserve && old.useSidecar && source === 'antigravity' && record.client !== 'cli') r.useSidecar = true
    if (record.messages[0]?.at) r.created = record.messages[0].at
    for (const m of record.messages) r.delivered = s.append(r.id, m.author, m.body, [], m.at).seq
    r.origin.through = r.delivered || 0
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
    project,
    origin.id,
    origin.archived,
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
            next.body.replace(/^# Files mentioned by the user:[\s\S]*?## My request:\s*/, '').trim() === m.body)
        )
      }),
      '原记录出现分歧，已保留本地会话，未覆盖任何消息',
      409,
    )
    const extra = record.messages.slice(old.length)
    const rename = now.origin.title && now.topic === now.origin.title && record.title &&
      record.title !== now.origin.title
    if (
      !rename && !extra.length &&
      now.origin.limited === !!record.limited &&
      (!record.client || now.origin.client === record.client) &&
      (!record.model || (record.model === now.origin.model && record.effort === now.origin.effort))
    )
      return { added: 0 }
    if (rename) now.topic = now.origin.title = record.title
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
