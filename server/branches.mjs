import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { samePath } from './windows.mjs'
import { cleanEnv, command } from './runtime.mjs'
import { check } from './store.mjs'
import { verifyProject } from './projects.mjs'

const run = promisify(execFile)
async function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([key]) => !key.startsWith('GIT_')))
  const { stdout } = await run(
    ...command('git', [
      '--no-optional-locks',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'submodule.recurse=false',
      '-c',
      'advice.detachedHead=false',
      ...args,
    ]),
    {
      windowsHide: true,
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
    },
  )
  return stdout.replace(/\r?\n$/, '')
}
async function inspect(cwd) {
  const root = await git(cwd, 'rev-parse', '--show-toplevel').catch(() => null)
  if (!root || !samePath(await realpath(root), await realpath(cwd))) return { git: false }
  const [rows, head, revision] = await Promise.all([
    git(
      cwd,
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(worktreepath)%00%(symref)',
      'refs/heads',
      'refs/remotes',
    ),
    git(cwd, 'symbolic-ref', '-q', 'HEAD').catch(() => ''),
    git(cwd, 'rev-parse', '--verify', 'HEAD').catch(() => ''),
  ])
  const current = head.replace(/^refs\/heads\//, '')
  const local = []
  const remote = []
  for (const row of rows.split(/\r?\n/)) {
    const [ref, oid, occupied, sym] = row.split('\0')
    if (!ref || !oid || sym) continue
    const name = ref.replace(/^refs\/(heads|remotes)\//, '')
    if (ref.startsWith('refs/heads/')) local.push({ name, oid, inUse: !!occupied && name !== current })
    if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) remote.push(name)
  }
  return { git: true, current, revision, local, remote }
}
export async function branches(s, p) {
  return inspect(await verifyProject(s, p))
}
export async function switchBranch(s, p, args, idle = () => true) {
  check(args.confirm === true, '请先确认切换本地分支')
  const cwd = await verifyProject(s, p)
  const inspectTarget = async () => {
    check(idle(), '此项目仍有回复或任务在运行，请完成后再切换', 409)
    const result = await inspect(cwd)
    check(result.git && result.revision && result.current, '请先在 Git 中确认当前分支和提交', 409)
    check(
      args.current === result.current && args.revision === result.revision,
      '当前分支或提交已变化，请刷新后重试',
      409,
    )
    const desired = result.local.find((b) => b.name === args.name)
    check(
      desired && desired.name !== result.current && !desired.name.startsWith('-') && desired.oid === args.oid,
      '目标分支已变化，请刷新后重试',
      409,
    )
    check(!desired.inUse, '目标分支已在另一工作树中使用', 409)
  }
  await inspectTarget()
  const gitDir = await git(cwd, 'rev-parse', '--absolute-git-dir')
  const operations = [
    'MERGE_HEAD',
    'rebase-merge',
    'rebase-apply',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
    'index.lock',
    'sequencer',
  ]
  const active = await Promise.all(
    operations.map(async (key) =>
      access(join(gitDir, key)).then(
        () => true,
        () => false,
      ),
    ),
  )
  check(!active.some(Boolean), '仓库正在处理其他 Git 操作，请完成后再试', 409)
  const dirty = await git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=normal').catch(() => null)
  check(dirty === '', '项目有未提交的修改或无法确认工作区状态，已保留原分支', 409)
  check((await verifyProject(s, p)) === cwd, '项目位置已变化', 409)
  await inspectTarget()
  check(idle(), '项目正在使用中', 409)
  // Ordinary local switch only. Never force checkout, overwrite ignored
  // files, follow remote guesses, stash, fetch or merge automatically.
  await git(cwd, 'switch', '--no-guess', '--no-overwrite-ignore', '--', args.name).catch(() =>
    check(false, 'Git 未完成切换，请刷新并检查工作树和本地变更', 409),
  )
  const updated = await inspect(cwd)
  check(updated.current === args.name, '分支状态已变化，请重新检查', 409)
  return updated
}
// What a team run may have touched: uncommitted paths under the project folder
// and a short diff stat against HEAD. Never reads file contents.
export async function worktreeChanges(cwd) {
  const root = await git(cwd, 'rev-parse', '--show-toplevel').catch(() => null)
  if (!root) return { git: false, count: 0, files: [] }
  const rows = (await git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=normal', '--', '.')).split(
    '\0',
  )
  const files = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row) continue
    files.push({ state: row.slice(0, 2).trim() || '?', path: row.slice(3) })
    if (/^[RC]/.test(row)) i++ // -z puts the original path of a rename in the next field
  }
  const stat = files.length ? await git(cwd, 'diff', '--stat=96', 'HEAD', '--', '.').catch(() => '') : ''
  return { git: true, count: files.length, files: files.slice(0, 40), stat: stat.slice(-4000) }
}
