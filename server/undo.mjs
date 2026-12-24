// What one turn changed in a project, and how to take it back.
//
// A snapshot is a Git tree written with a private index and object store under
// the app's data folder. The project's own repository is only read: no commit,
// stash, ref, index entry or hook of the user is touched.
import { existsSync, lstatSync } from 'node:fs'
import { appendFile, copyFile, lstat, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { git, runGit } from './git.mjs'
import { check, hash, uid } from './store.mjs'
import { samePath } from './windows.mjs'

const maxFiles = 20000
const maxBytes = 500 * 1024 * 1024
// Content the project's own repository does not hold is copied, so keep it lower.
const maxCopied = 200 * 1024 * 1024
const maxChanged = 2000
const keepTurns = 10
const keepFor = 14 * 24 * 60 * 60 * 1000
const key = (scope) => 'undo:' + scope
const nul = (text) => text.split('\0').filter(Boolean)

const reasons = {
  commit: '这一轮里提交过或切换过分支，请用 Git 处理',
  overlap: '同一时间还有别的任务在改这个项目，分不清是谁改的',
  nested: '改动涉及子模块或嵌套仓库，请手动处理',
  many: '改动的文件太多，请用 Git 处理',
}
export const blockedText = (reason) => reasons[reason] || ''

export function turnUndo(s) {
  const lines = new Map()
  const open = new Map()

  // One operation at a time per project: they share an index.
  function serial(dir, fn) {
    const next = (lines.get(dir) || Promise.resolve()).then(fn, fn)
    const done = next.catch(() => {})
    lines.set(dir, done)
    void done.then(() => lines.get(dir) === done && lines.delete(dir))
    return next
  }
  async function place(cwd) {
    const top = await git(cwd, 'rev-parse', '--show-toplevel').catch(() => '')
    if (!top) return null
    const root = await realpath(top)
    const rel = relative(root, await realpath(cwd))
    if (rel.startsWith('..') || isAbsolute(rel)) return null
    return { root, rel: rel.replaceAll('\\', '/') || '.', dir: join(await realpath(s.folder), 'undo', hash(root).slice(0, 24)) }
  }
  const run = ({ root, dir }, ...args) => runGit(root, ['--literal-pathspecs', '--git-dir=' + dir, '--work-tree=' + root, ...args])
  const position = async (root) =>
    (
      await Promise.all([
        git(root, 'rev-parse', '--verify', 'HEAD').catch(() => ''),
        git(root, 'symbolic-ref', '-q', 'HEAD').catch(() => ''),
      ])
    ).join(' ')

  const listed = async ({ root, rel }, ...args) =>
    [...new Set(nul(await git(root, '--literal-pathspecs', 'ls-files', '-z', ...args, '--exclude-standard', '--', rel)))]
  async function size(root, files, cap) {
    let total = 0
    for (let i = 0; i < files.length && total <= cap; i += 200) {
      const sizes = await Promise.all(
        files.slice(i, i + 200).map((f) => lstat(join(root, f)).then((v) => (v.isFile() ? v.size : 0), () => 0)),
      )
      total = sizes.reduce((a, b) => a + b, total)
    }
    return total
  }
  // Large data folders would make every turn wait, so they are left out.
  async function small(at) {
    const [files, copied] = await Promise.all([listed(at, '-c', '-o'), listed(at, '-m', '-o')])
    return (
      files.length <= maxFiles &&
      (await size(at.root, files, maxBytes)) <= maxBytes &&
      (await size(at.root, copied, maxCopied)) <= maxCopied
    )
  }
  async function prepare(at) {
    const { root, dir } = at
    if (!existsSync(join(dir, 'HEAD'))) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await git(dir, 'init', '--bare', '--quiet', dir)
      for (const [name, value] of [['core.bare', 'false'], ['core.autocrlf', 'false'], ['core.safecrlf', 'false'], ['core.logAllRefUpdates', 'false'], ['gc.auto', '0']])
        await git(dir, '--git-dir=' + dir, 'config', name, value)
      await mkdir(join(dir, 'info'), { recursive: true })
      // Bytes in, bytes out: no line-ending, LFS or other conversion.
      await writeFile(join(dir, 'info', 'attributes'), '* -text -filter -ident -working-tree-encoding\n')
    }
    const path = async (name) => resolve(root, await git(root, 'rev-parse', '--git-path', name))
    // Committed content is read from the project instead of being copied.
    await mkdir(join(dir, 'objects', 'info'), { recursive: true })
    await writeFile(join(dir, 'objects', 'info', 'alternates'), (await path('objects')).replaceAll('\\', '/') + '\n')
    await copyFile(await path('info/exclude'), join(dir, 'info', 'exclude')).catch(() => writeFile(join(dir, 'info', 'exclude'), ''))
    await appendFile(join(dir, 'info', 'exclude'), '\n')
    // Left behind if the app stopped in the middle of a snapshot.
    await rm(join(dir, 'index.lock'), { force: true })
  }
  async function snapshot(at) {
    await run(at, 'add', '-A', '--', at.rel)
    // Files the project tracks although an ignore rule matches them.
    const forced = (await listed(at, '-c', '-i')).filter((f) => lstatSync(join(at.root, f), { throwIfNoEntry: false }))
    for (let i = 0; i < forced.length; i += 100) await run(at, 'add', '-f', '--', ...forced.slice(i, i + 100))
    return run(at, 'write-tree')
  }
  async function differences(at, from, to) {
    const rows = nul(await run(at, 'diff-tree', '-r', '-z', '--no-renames', from, to))
    const files = []
    for (let i = 0; i + 1 < rows.length; i += 2) {
      const [mode, next, , , state] = rows[i].slice(1).split(' ')
      files.push({ path: rows[i + 1], state, nested: mode === '160000' || next === '160000' })
    }
    return files
  }

  // Before a turn that may write. Null means this turn cannot be undone.
  async function begin(cwd) {
    const at = await place(cwd)
    if (!at) return null
    const mark = { id: uid(), at, started: Date.now(), overlap: false }
    const others = open.get(at.dir) || new Set()
    for (const other of others) other.overlap = mark.overlap = true
    open.set(at.dir, others.add(mark))
    try {
      if (!(await small(at))) throw Error('too large')
      await serial(at.dir, async () => {
        await prepare(at)
        mark.position = await position(at.root)
        mark.before = await snapshot(at)
        await run(at, 'update-ref', 'refs/turns/' + mark.id + '-before', mark.before)
      })
      return mark
    } catch {
      release(mark)
      return null
    }
  }
  function release(mark) {
    const others = open.get(mark.at.dir)
    others?.delete(mark)
    if (!others?.size) open.delete(mark.at.dir)
  }
  // After the turn ended, also when it failed or was stopped halfway.
  async function finish(mark, scope, details = {}) {
    if (!mark) return null
    try {
      const { at } = mark
      const entry = await serial(at.dir, async () => {
        const after = await snapshot(at)
        const files = await differences(at, mark.before, after)
        const moved = (await position(at.root)) !== mark.position
        const reason = moved ? 'commit' : mark.overlap ? 'overlap' : files.some((f) => f.nested) ? 'nested' : files.length > maxChanged ? 'many' : ''
        if (files.length) await run(at, 'update-ref', 'refs/turns/' + mark.id + '-after', after)
        const stat = files.length ? await run(at, 'diff-tree', '-r', '--no-renames', '--shortstat', mark.before, after) : ''
        return {
          ...details,
          id: mark.id,
          root: at.root,
          cwd: at.rel,
          started: mark.started,
          ended: Date.now(),
          before: mark.before,
          after,
          count: files.length,
          files: files.slice(0, 40).map(({ state, path }) => ({ state, path })),
          stat: stat.trim().slice(0, 200),
          state: reason ? 'blocked' : 'ready',
          ...(reason ? { reason } : {}),
        }
      })
      s.tx(() => s.set(key(scope), [...(s.get(key(scope)) || []), entry].slice(-keepTurns)))
      return entry
    } catch {
      return null
    } finally {
      release(mark)
    }
  }
  const turns = (scope) => s.get(key(scope)) || []

  // Writes the files of one turn back. Git checks every path first and changes
  // nothing if one of them no longer looks the way the turn left it.
  async function apply(scope, id, cwd, redo = false) {
    const entry = turns(scope).find((t) => t.id === id)
    check(entry && entry.state === (redo ? 'undone' : 'ready') && entry.count, '这一轮的改动不能再' + (redo ? '恢复' : '撤销') + '，请刷新', 409)
    const at = await place(cwd)
    check(at && samePath(at.root, entry.root) && at.rel === entry.cwd, '项目位置已变化，不能撤销', 409)
    const [from, to] = redo ? [entry.before, entry.after] : [entry.after, entry.before]
    const gone = '找不到这一轮的快照，不能撤销。请用 Git 处理'
    await serial(at.dir, async () => {
      check(existsSync(join(at.dir, 'HEAD')), gone, 409)
      await prepare(at)
      for (const tree of [from, to]) await run(at, 'cat-file', '-e', tree + '^{tree}').catch(() => check(false, gone, 409))
      const now = await snapshot(at)
      const wanted = await differences(at, from, to)
      const paths = new Set(wanted.map((f) => f.path))
      const later = (await differences(at, from, now)).filter((f) => paths.has(f.path)).map((f) => f.path)
      check(
        !later.length,
        '这些文件后来又被改过，为免覆盖，什么都没有动：' + later.slice(0, 5).join('、') + (later.length > 5 ? ' 等 ' + later.length + ' 个' : ''),
        409,
      )
      const target = await merged(at, now, to, wanted)
      await run(at, 'read-tree', '-m', '-u', now, target).catch(() =>
        check(false, '有文件正在变化或被占用，什么都没有动。请稍后重试', 409),
      )
    })
    s.tx(() =>
      s.set(key(scope), turns(scope).map((t) => (t.id === id ? { ...t, state: redo ? 'ready' : 'undone', changed: Date.now() } : t))),
    )
    return { ...entry, state: redo ? 'ready' : 'undone' }
  }
  // The current tree with only the turn's own paths replaced.
  async function merged(at, now, to, wanted) {
    const index = join(at.dir, 'merge-' + uid())
    const step = (...args) => runGit(at.root, ['--literal-pathspecs', '--git-dir=' + at.dir, '--work-tree=' + at.root, ...args], index)
    try {
      await step('read-tree', now)
      const removed = wanted.filter((f) => f.state === 'D').map((f) => f.path)
      const written = new Set(wanted.filter((f) => f.state !== 'D').map((f) => f.path))
      for (let i = 0; i < removed.length; i += 100) await step('update-index', '--force-remove', '--', ...removed.slice(i, i + 100))
      const entries = nul(await step('ls-tree', '-r', '-z', to)).flatMap((row) => {
        const [info, path] = [row.slice(0, row.indexOf('\t')), row.slice(row.indexOf('\t') + 1)]
        const [mode, , oid] = info.split(' ')
        return written.has(path) ? [['--cacheinfo', mode + ',' + oid + ',' + path]] : []
      })
      for (let i = 0; i < entries.length; i += 100) await step('update-index', '--add', '--replace', ...entries.slice(i, i + 100).flat())
      return await step('write-tree')
    } finally {
      await rm(index, { force: true })
    }
  }

  // Forget old turns and the content only they needed.
  async function prune(now = Date.now()) {
    const rows = s.db.prepare("SELECT k, v FROM records WHERE k GLOB 'undo:*'").all()
    const wanted = new Set()
    for (const { k, v } of rows) {
      const all = JSON.parse(v) || []
      const kept = all.filter((t) => t.ended > now - keepFor)
      if (!kept.length) s.db.prepare('DELETE FROM records WHERE k=?').run(k)
      else if (kept.length !== all.length) s.set(k, kept)
      for (const t of kept) wanted.add(t.id)
    }
    const home = join(await realpath(s.folder), 'undo')
    for (const name of await readdir(home).catch(() => [])) {
      const dir = join(home, name)
      if (open.has(dir)) continue
      await serial(dir, async () => {
        const bare = (...args) => runGit(dir, ['--git-dir=' + dir, ...args])
        const refs = (await bare('for-each-ref', '--format=%(refname)', 'refs/turns/').catch(() => '')).split('\n').filter(Boolean)
        const stale = refs.filter((ref) => !wanted.has(ref.slice('refs/turns/'.length).replace(/-(?:before|after)$/, '')))
        if (stale.length === refs.length) return rm(dir, { recursive: true, force: true })
        for (const ref of stale) await bare('update-ref', '-d', ref)
        if (stale.length) await bare('gc', '--prune=now', '--quiet')
      }).catch(() => {})
    }
  }
  return { begin, finish, cancel: release, turns, apply, prune }
}
