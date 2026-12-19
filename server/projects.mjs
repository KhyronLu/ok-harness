import { mkdir, realpath, stat, access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, isAbsolute, parse } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { base, orca } from './orca.mjs'
import { cleanEnv } from './local.mjs'
import { check, line } from './store.mjs'
import { codexThreads, readCodex } from './codex-history.mjs'
const exec = promisify(execFile)
const defaultRoot = join(homedir(), 'Documents', 'Codex')
export async function pickFolder() {
  check(process.platform === 'darwin', '请粘贴文件夹的绝对路径')
  const selected = await exec(
    '/usr/bin/osascript',
    ['-e', 'POSIX path of (choose folder with prompt "选择项目文件夹")'],
    { timeout: 90000 },
  ).catch(() => null)
  return { path: selected?.stdout.trim().replace(/\/$/, '') || '' }
}
async function folder(input) {
  const path = line(input, 4000).replace(/^~\//, homedir() + '/')
  check(isAbsolute(path) && !/[\r\n]/.test(path), '请填写文件夹的完整路径')
  const actual = await realpath(path).catch(() => null)
  check(actual && (await stat(actual)).isDirectory(), '文件夹不存在或无权访问')
  check(actual !== parse(actual).root, '请选择具体的项目目录')
  return actual
}
const git = async (cwd, ...args) => {
  const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !k.startsWith('GIT_')))
  return exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], { env, cwd, timeout: 20000 })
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
    check(path !== homedir(), '请选择具体的项目目录')
    const hasGit = await access(join(path, '.git')).then(
      () => true,
      () => false,
    )
    kind = hasGit ? 'git' : 'folder'
  }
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
export async function threads(project, cursor, archived = false) {
  if (cursor) line(cursor, 2048)
  const [desktop, native] = await Promise.allSettled([
    codexThreads(project, cursor, archived),
    cursor || archived ? [] : orcaThreads(project),
  ])
  return {
    items: [...(desktop.value?.items || []), ...(native.value || [])].sort((a, b) => b.updated - a.updated),
    cursor: desktop.value?.cursor,
    unavailable: [
      ...(desktop.status === 'rejected' ? ['Codex'] : []),
      ...(native.status === 'rejected' ? ['Orca'] : []),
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
export async function importHistory(s, project, source, id, read, archived = false, agentInfo) {
  check(['codex', 'orca'].includes(source) && typeof id === 'string' && /^[a-zA-Z0-9-]{8,80}$/.test(id))
  const find = () =>
    s
      .rooms()
      .find(
        (r) =>
          r.project === project.id &&
          ((r.origin?.source === source && r.origin.id === id) ||
            (source === 'orca' && Object.values(r.sessions).includes(id))),
      )
  const existing = find()
  if (existing) return { id: existing.id }
  const record = await (read || (source === 'orca' ? readOrca : readCodex))(project, id, archived)
  return s.tx(() => {
    const old = find()
    if (old) return { id: old.id }
    const r = s.create({ kind: 'chat', members: [record.agent], project: project.id, topic: record.title })
    if (source === 'orca') r.sessions[record.agent] = id
    const supported = agentInfo?.models?.find((m) => m.id === record.model)
    if (supported) {
      r.models[record.agent] = record.model
      if (supported.efforts?.some((e) => e.value === record.effort)) r.efforts[record.agent] = record.effort
    }
    r.origin = { source, id, archived: !!record.archived, limited: !!record.limited, updated: record.updated }
    if (record.messages[0]?.at) r.created = record.messages[0].at
    for (const m of record.messages) r.delivered = s.append(r.id, m.author, m.body, [], m.at).seq
    r.origin.through = r.delivered || 0
    s.save(r)
    return { id: r.id }
  })
}

// A desktop thread remains owned by Codex. Only pull new turns while this
// room is still a mirror. Never overwrite or reorder the user's local branch.
export async function syncHistory(s, project, id, read = readCodex) {
  const source = s.room(id)
  const origin = source.origin
  check(
    project?.id === source.project && project?.path && origin?.source === 'codex',
    '请选择已连接的 Codex 历史',
  )
  const compatible = (r) =>
    r.origin?.id === origin.id &&
    !r.active &&
    !r.queue.length &&
    !r.sessions.codex &&
    (s.recent(r.id, 1)[0]?.seq || 0) === r.origin.through
  check(compatible(source), '已在此处续写，保留当前分支，未合并原会话', 409)
  const record = await read(project, origin.id, origin.archived)
  return s.tx(() => {
    const now = s.room(id)
    check(compatible(now), '会话已变化，请重试', 409)
    const old = s.read(id, 0, 2200)
    check(
      old.every((m, i) => record.messages[i]?.author === m.author && record.messages[i].body === m.body),
      '原记录出现分歧，已保留本地会话，未覆盖任何消息',
      409,
    )
    const extra = record.messages.slice(old.length)
    for (const m of extra) now.delivered = s.append(id, m.author, m.body, [], m.at).seq
    now.origin = {
      ...now.origin,
      through: now.delivered || 0,
      updated: record.updated,
      limited: !!record.limited,
    }
    s.save(now)
    return { added: extra.length }
  })
}
