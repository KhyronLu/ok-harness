import { homedir, tmpdir } from 'node:os'
import { isAbsolute, parse, resolve, sep } from 'node:path'
import { windows, localPath, pathKey, samePath } from './windows.mjs'
import { installed } from './runtime.mjs'
import { desktopCodexIndex, desktopIndexAvailable } from './codex-desktop.mjs'
import { codexIndex } from './codex-history.mjs'
import { desktopIndex } from './desktop-history.mjs'
import { agentIndex } from './agent-history.mjs'
import { identity, localRecord, verifyProject } from './projects.mjs'
import { check, uid } from './store.mjs'

// Discovery is user-initiated. Do not walk project files or create any
// rooms until requested. An absent client cannot block the other readers.
export async function historyIndex(
  archives,
  readers = {
    ...(process.platform === 'darwin' || (windows && desktopIndexAvailable())
      ? { codex: (archives) => desktopCodexIndex(archives, undefined, installed('codex')) }
      : installed('codex') ? { codex: codexIndex } : {}),
    antigravity: (a) => desktopIndex('antigravity', a),
    claude: (a) => desktopIndex('claude', a),
    dsh: (a) => agentIndex('dsh', a),
    workbuddy: (a) => agentIndex('workbuddy', a),
  },
) {
  const entries = Object.entries(readers)
  const results = await Promise.allSettled(entries.map(async ([, read]) => read(archives)))
  return {
    rows: results.flatMap((r) => r.value?.rows || []),
    unavailable: results.flatMap((r, i) =>
      r.status === 'rejected' || r.value.partial ? [entries[i][0]] : [],
    ),
  }
}

function eligible(path) {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    /[\x00-\x1f]/.test(path) ||
    path.length > 4000 ||
    resolve(path) !== path ||
    path === parse(path).root ||
    samePath(path, homedir()) ||
    path === '/Users' ||
    path === '/Volumes'
  )
    return false
  const excluded = windows ? [resolve(tmpdir())] : ['/tmp', '/private/tmp', '/private/var/folders', '/var/folders', resolve(tmpdir())]
  return !excluded.some((root) => samePath(path, root) || pathKey(path).startsWith(pathKey(root) + sep))
}

const same = (a, b) => a.every((v, i) => v === b?.[i])
// Keep paths, source session keys and directory identities bound to this
// local browser's preview. The apply request can only select opaque keys.
export function projectDiscovery(s, inventory, scan = historyIndex, allowed = eligible, keep = (rows) => rows) {
  const plans = new Map()
  const existing = (path) => inventory().projects.find((p) => samePath(p.path, path))
  async function preview(session, archives) {
    const { rows, unavailable } = await scan(archives)
    const byPath = new Map()
    for (const { path: raw, source, id, archived } of keep(rows)) {
      const path = localPath(raw)
      if (!allowed(path) || (archived && !archives)) continue
      const key = pathKey(path)
      if (!byPath.has(key)) byPath.set(key, { path, sources: new Set(), threads: new Map() })
      const group = byPath.get(key)
      group.sources.add(source)
      if (id) group.threads.set(source + ':' + id, { source, thread: id, archived: !!archived })
    }
    const candidates = new Map()
    let skipped = 0
    for (const { path: fromIndex, sources, threads } of byPath.values()) {
      const stamp = await identity(fromIndex).catch(() => null)
      // A symlink target might be a completely different project. Match
      // the same exact working directory used by the history readers.
      if (!stamp || !samePath(stamp[0], fromIndex)) {
        skipped++
        continue
      }
      const path = stamp[0]
      const record = localRecord(path, stamp)
      const previous = s.get('registered:' + record.linked.id)
      if (previous && (previous.linked.offline || !same(stamp, previous.identity))) {
        skipped++
        continue
      }
      const counts = Object.fromEntries([...sources].map((source) => [source, 0]))
      for (const t of threads.values()) counts[t.source]++
      const row = {
        key: uid(),
        name: record.linked.name,
        path,
        counts,
        existing: !!existing(path),
        count: threads.size,
      }
      candidates.set(row.key, { record, row, threads: [...threads.values()] })
    }
    const now = Date.now()
    for (const [key, plan] of plans) if (plan.until < now) plans.delete(key)
    if (plans.size >= 16) plans.delete(plans.keys().next().value)
    plans.set(session, { candidates, until: now + 15 * 60000 })
    return { projects: [...candidates.values()].map((c) => c.row), skipped, unavailable }
  }

  async function apply(session, keys, save) {
    const plan = plans.get(session)
    check(plan?.until > Date.now(), '预览已过期，请重新扫描', 409)
    check(
      Array.isArray(keys) &&
        keys.length &&
        keys.length <= plan.candidates.size &&
        new Set(keys).size === keys.length &&
        keys.every((k) => plan.candidates.has(k)),
      '项目列表已变化，请重新扫描',
      409,
    )
    const catalog = inventory().projects
    const add = [],
      history = [],
      failed = [],
      repos = new Set()
    let count = 0
    for (const key of keys) {
      const { record, threads } = plan.candidates.get(key)
      const { path } = record.linked
      const current = existing(path)
      try {
        check(same(record.identity, await identity(path)))
        if (current) await verifyProject(s, current)
        else {
          check(!s.get('registered:' + record.linked.id))
          add.push(record)
        }
      } catch {
        failed.push(key)
        continue
      }
      repos.add(current?.repo || record.linked.repo)
      count += threads.length
      if (save) for (const t of threads) history.push({ ...t, project: current?.id || record.linked.id })
    }
    check(inventory().projects === catalog && plans.get(session) === plan, '项目列表已变化，请重新扫描', 409)
    s.tx(() => {
      for (const record of add) s.set('registered:' + record.linked.id, record)
      if (keys.length > failed.length) s.set('project-sync-seen', true)
    })
    inventory().projects = [...catalog, ...add.map((r) => r.linked)]
    plans.delete(session)
    return { added: add.length, count, failed, history, repos: [...repos] }
  }
  return { preview, apply }
}
