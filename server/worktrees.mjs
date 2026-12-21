// Only server-issued handles are stored on the room. No endpoint accepts a
// filesystem path, patch, ref or Git option supplied by the caller.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { check, uid } from './store.mjs'
import { identity, projectKey, verifyProject } from './projects.mjs'
import { checkGitIdle } from './branches.mjs'
import { git, runGit } from './git.mjs'
import { samePath } from './windows.mjs'

const ref = (cwd) => git(cwd, 'symbolic-ref', '-q', 'HEAD').catch(() => '')
const head = (cwd) => git(cwd, 'rev-parse', '--verify', 'HEAD')
const treeKey = (id) => 'team-tree:' + id
export const pendingTree = (s, id) => s.get(treeKey(id))
export async function treeBase(cwd) {
  const root = await git(cwd, 'rev-parse', '--show-toplevel').catch(() => '')
  if (!root || !samePath(await realpath(root), cwd)) return { git: false }
  const base = await head(cwd).catch(() => '')
  return { git: true, base, ref: await ref(cwd) }
}
async function directory(s, cwd) {
  const home = await realpath(s.folder)
  const dir = join(home, 'worktrees')
  const rel = relative(cwd, dir)
  check(isAbsolute(rel) || rel.startsWith('..' + sep) || rel === '..', '应用数据目录不能放在项目内')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  check(samePath(dir, await realpath(dir)), '工作树根目录已被替换')
  return dir
}
export async function createTree(s, p, r) {
  const cwd = await verifyProject(s, p)
  const { base, ref } = await treeBase(cwd)
  check(base && base === r.work.base && ref === r.work.ref, '项目分支或起点已变化，请重新确认', 409)
  const dir = await directory(s, cwd)
  const counter = 'tree-counter:' + r.id
  const prefix = 'okh/' + r.id.slice(0, 8) + '-'
  const existing = await git(cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/okh/')
  let n = s.get(counter) || 0
  do n++
  while (existing.split('\n').includes(prefix + n))
  const branch = prefix + n
  const id = uid()
  const path = join(dir, id)
  check(!pendingTree(s, r.id), '请先处理现有工作树', 409)
  await git(cwd, 'worktree', 'add', '-b', branch, '--', path, base).catch(() =>
    check(false, '创建独立工作树失败，请检查 Git 权限、分支和可用空间', 409),
  )
  const tree = { id, branch, base, ref, identity: await identity(path), binding: r.work.projectKey }
  // Stop may race checkout. Persist the handle even for an interrupted run.
  s.tx(() => {
    s.set(counter, n)
    s.set(treeKey(r.id), tree)
    const now = s.room(r.id)
    now.work.tree = { id, branch }
    s.save(now)
  })
  return tree
}
export async function verifyTree(s, p, tree) {
  const cwd = await verifyProject(s, p)
  check(tree && tree.binding === projectKey(s, p), '工作树与关联项目不一致', 409)
  const path = join(await directory(s, cwd), tree.id)
  const current = await identity(path).catch(() => null)
  const message = '独立工作树目录、分支或提交已变化，已保留现场，请手动检查'
  check(current && current.every((v, i) => v === tree.identity[i]) && samePath(path, current[0]), message, 409)
  const rows = await git(cwd, 'worktree', 'list', '--porcelain', '-z')
  const name = 'refs/heads/' + tree.branch
  check(
    rows.split('\0\0').some((row) => {
      const [location, revision, branch] = row.split('\0')
      return (
        samePath(location.slice(9), path) && revision === 'HEAD ' + tree.base && branch === 'branch ' + name
      )
    }) &&
      (await ref(path)) === name &&
      (await head(path)) === tree.base,
    message,
    409,
  )
  return path
}
// Build one snapshot including new files, deletions, modes and binary data.
// A throwaway index leaves both real indexes untouched.
async function snapshot(s, p, tree, consume) {
  const path = await verifyTree(s, p, tree)
  const temp = await mkdtemp(join(s.folder, 'diff-'))
  try {
    const index = join(await realpath(temp), 'index')
    const run = (...args) => runGit(path, args, index)
    await run('read-tree', tree.base)
    await run('add', '-A', '--', '.')
    const diff = (...args) =>
      run('diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', ...args, tree.base, '--', '.')
    const rows = (await diff('--name-status', '-z')).split('\0')
    const files = []
    for (let i = 0; i + 1 < rows.length; i += 2) files.push({ state: rows[i], path: rows[i + 1] })
    const stat = files.length ? await diff('--stat=96') : ''
    const changes = {
      git: true,
      snapshot: await run('write-tree'),
      count: files.length,
      files: files.slice(0, 40),
      stat: stat.slice(-4000),
    }
    if (consume) consume.review(changes)
    if (consume && files.length) {
      check(!/^:(?:160000 |\d+ 160000 )/m.test(await diff('--raw')), '请先手动处理子模块或嵌套仓库')
      const patch = join(await realpath(temp), 'changes.patch')
      await diff('--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', '--output=' + patch)
      await consume.apply(patch)
    }
    return changes
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
export const treeChanges = (s, p, tree) => snapshot(s, p, tree)

export async function resolveTree(s, p, r, a, idle) {
  const tree = pendingTree(s, r.id)
  check(
    tree && tree.id === a.treeId && a.confirm === true && ['apply', 'discard'].includes(a.action),
    '请重新确认这个工作树',
    409,
  )
  const cwd = await verifyProject(s, p)
  const available = () => check(idle() && pendingTree(s, r.id)?.id === tree.id, '项目正在使用，请稍后重试', 409)
  const clean = async () => {
    await verifyProject(s, p)
    check(
      (await head(cwd)) === tree.base && (await ref(cwd)) === tree.ref,
      '主工作区的分支或提交已变化，不能应用',
      409,
    )
    await checkGitIdle(cwd)
    check(
      !(await git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none')),
      '主工作区有未提交的改动，请先处理后再应用。独立工作树已保留',
      409,
    )
    available()
  }
  const applying = a.action === 'apply'
  if (applying && !tree.applied) {
    await clean()
    const changes = await snapshot(s, p, tree, {
      review(current) {
        if (r.work.changes?.snapshot === current.snapshot) return
        const now = s.room(r.id)
        now.work.changes = current
        s.save(now)
        check(false, '工作树内容有变化，已刷新摘要，请重新确认应用', 409)
      },
      async apply(patch) {
        const conflict = () => check(false, '改动与主工作区冲突，未应用。独立工作树已保留', 409)
        await git(cwd, 'apply', '--check', '--binary', '--', patch).catch(conflict)
        await clean()
        await git(cwd, 'apply', '--binary', '--whitespace=nowarn', '--', patch).catch(conflict)
      },
    })
    tree.applied = true
    tree.changes = changes
    s.tx(() => {
      s.set(treeKey(r.id), tree)
      const now = s.room(r.id)
      now.work.tree.applied = true
      now.work.changes = changes
      s.save(now)
    })
  }
  if (tree.applied && applying) {
    const current = await treeChanges(s, p, tree)
    check(current.snapshot === tree.changes.snapshot, '改动已应用，但工作树又有改动，请先手动保存后再清理', 409)
  }
  const path = await verifyTree(s, p, tree)
  available()
  await git(cwd, 'worktree', 'remove', '--force', '--', path).catch(() =>
    check(false, tree.applied ? '改动已应用，清理失败，请重试清理' : '工作树清理失败，已保留分支', 409),
  )
  // Delete only our untouched ref, never a user commit.
  const removed = await git(cwd, 'update-ref', '-d', 'refs/heads/' + tree.branch, tree.base).then(
    () => true,
    () => false,
  )
  s.tx(() => {
    s.set(treeKey(r.id), null)
    const now = s.room(r.id)
    if (tree.changes) now.work.changes = tree.changes
    delete now.work.tree
    now.work.resolution = tree.applied ? '已应用到项目' : '已丢弃独立工作树'
    if (!removed) now.work.resolution += '，请手动检查分支 ' + tree.branch
    s.save(now)
  })
  return { removed }
}
