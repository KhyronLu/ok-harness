// Data format and cache accounting follow WhiteBr1ck/agy-powertools (MIT).
// No third-party code is loaded from the user's editable plug-in directory.
import { DatabaseSync } from 'node:sqlite'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { fields, first, milliseconds, nested } from '../vendor/agy-powertools/protobuf.mjs'
import { resolveRequestSpeed } from '../vendor/agy-powertools/speed.mjs'
import { hash } from './store.mjs'
import { alias, count, label, number, numbers, failureKind } from './usage-events.mjs'

export const geminiHome = join(homedir(), '.gemini')
const plugin = (root, source) =>
  join(root, source === 'cli' ? 'antigravity-cli' : 'antigravity', 'plugin_data', 'agy-powertools')
const stamp = (ms) => (number(ms) && ms > 10 ** 12 ? Math.floor(ms) : null)

async function regular(path, max) {
  if ((await realpath(path)) !== path) throw Error()
  const st = await lstat(path)
  if (!st.isFile() || st.size > max) throw Error()
  return st
}

// Read only the *new CLI session* that this process just created. No broad
// scan of chat databases. The plug-in is optional for this measurement.
export async function cliGenerations(id, root = geminiHome) {
  if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return
  const path = join(root, 'antigravity-cli', 'conversations', id + '.db')
  let db
  try {
    await regular(path, 1024 ** 3)
    db = new DatabaseSync(pathToFileURL(path).href + '?immutable=1', {
      readOnly: true,
      allowExtension: false,
    })
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;')
    const size = db.prepare('SELECT sum(length(data)) AS size,count(*) AS rows FROM gen_metadata').get()
    if (!size.rows || size.rows > 1000 || size.size > 32 * 1024 * 1024) return
    const results = []
    for (const { data } of db.prepare('SELECT data FROM gen_metadata ORDER BY idx').iterate()) {
      const g = fields(data),
        chat = nested(g, 1),
        u = nested(chat, 4)
      if (!u.has(2) && !u.has(5)) return
      const fresh = count(first(u, 2, 0)),
        cached = count(first(u, 5, 0)),
        output = count(first(u, 3, 0))
      if (fresh == null || cached == null || output == null) return
      const ttftMs = number(milliseconds(first(chat, 11))),
        streamingMs = number(milliseconds(first(chat, 12)))
      results.push({
        input: fresh + cached,
        cached,
        output,
        reasoning: count(first(u, 9)),
        ttftMs,
        retries: count(first(chat, 14)),
        failed: !!first(g, 5)?.length,
        ...resolveRequestSpeed({ outputTokens: output, ttftMs, streamingMs }),
      })
    }
    return results
  } catch {
    /* Missing, locked, or a newer schema. Fall back to ACP. */
  } finally {
    db?.close()
  }
}

// Only fixed file names are accepted. Cache parsed, projected rows privately
// by filesystem version, not raw JSON, account IDs, errors or project paths.
export async function powerInstalled(root = geminiHome) {
  for (const source of ['app', 'cli']) {
    try {
      await regular(join(plugin(root, source), 'usage-history-cache.json'), 64 * 1024 * 1024)
      return true
    } catch {}
  }
  return false
}
export function powerTools(root = geminiHome) {
  const cache = new Map()
  async function read(source, name, project, max = 2 * 1024 * 1024) {
    const path = join(plugin(root, source), name + '.json')
    let file
    try {
      const stat = await regular(path, max)
      const version = [stat.ino, stat.mtimeMs, stat.size].join('-')
      if (cache.get(path)?.version === version) return cache.get(path)
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      const live = await file.stat()
      if (!live.isFile() || live.ino !== stat.ino || live.size !== stat.size) throw Error()
      const data = project(JSON.parse(await file.readFile('utf8')))
      const record = { version, data, updated: Math.floor(stat.mtimeMs) }
      cache.set(path, record)
      return record
    } catch (e) {
      cache.delete(path)
      return { issue: e.code === 'ENOENT' ? 'missing' : 'unreadable' }
    } finally {
      await file?.close()
    }
  }
  const historical = (source) =>
    read(
      source,
      'usage-history-cache',
      (list) => {
        if (!Array.isArray(list) || list.length > 150000) throw Error()
        const seen = new Set(),
          rows = []
        for (const item of list) {
          const at = stamp(item?.timestampMs)
          if (!at) continue
          const id = typeof item.id === 'string' ? item.id : null
          if (id && seen.has(id)) continue
          if (id) seen.add(id)
          const session = alias(source, item.conversationId)
          const fresh = count(item.inputTokens),
            cached = count(item.cacheReadTokens)
          const role = [item.kind, item.role]
          const phase = role.includes('compaction')
            ? 'compaction'
            : role.includes('checkpoint')
              ? 'checkpoint'
              : 'chat'
          const status =
            item.status === 'error' || !!item.error
              ? 'error'
              : item.status === 'success'
                ? 'success'
                : 'unknown'
          const input = fresh == null ? null : fresh + (cached ?? 0)
          const model = label(item.model, 'Unknown')
          rows.push({
            observation: id && hash(id),
            owner: identity(item.accountEmail),
            at,
            session,
            phase,
            channel: source,
            status,
            model,
            failure:
              status === 'error' || item.retries
                ? failureKind(item.error || item.retryErrors?.[0])
                : undefined,
            provider: 'Antigravity',
            source: 'PowerTools',
            unit: 'request',
            step: count(item.stepIndex),
            actual: label(item.responseModel),
            ...numbers({ ...item, input, cached, output: item.outputTokens, reasoning: item.thinkingTokens }),
          })
        }
        return rows
      },
      64 * 1024 * 1024,
    )

  // Emails are resolved to local ordinal labels. No email/hash of an email
  // ever reaches the API or the usage ledger.
  const identity = (email) => alias('account', typeof email === 'string' ? email.trim().toLowerCase() : '')
  const accounts = async () => {
    const [timeline, snapshots] = await Promise.all([
      read('app', 'account-timeline', (list) =>
        list
          .map((e) => ({ id: identity(e.email), since: number(e.sinceMs) }))
          .filter((e) => e.id && e.since != null)
          .sort((a, b) => a.since - b.since),
      ),
      read('app', 'quota-snapshots', (map) =>
        Object.values(map)
          .map((s) => ({
            id: identity(s.email),
            observedAt: stamp(s.observedAt),
            windows: s.groups.slice(0, 30).flatMap((g) =>
              g.buckets.slice(0, 8).map((b) => {
                const fraction = number(b.remainingFraction),
                  percent = fraction != null ? fraction * 100 : number(b.remainingPercent)
                return {
                  group: label(g.displayName, 'Antigravity'),
                  window: label(b.window, 'unknown'),
                  remaining: percent != null && percent <= 100 ? Number(percent.toFixed(2)) : null,
                  reset: stamp(b.resetTimeMs),
                }
              }),
            ),
          }))
          .filter((s) => s.observedAt && s.windows.length)
          .sort((a, b) => b.observedAt - a.observedAt),
      ),
    ])
    const entries = timeline.data || [],
      snap = snapshots.data || []
    const ids = [...new Set([...entries, ...snap].map((x) => x.id).filter(Boolean))]
    const account = (id) => (id ? 'A' + (ids.indexOf(id) + 1) : '')
    return {
      forTime: (at, owner) =>
        owner
          ? ids.includes(owner)
            ? account(owner)
            : ''
          : account(entries.findLast((e) => e.since <= at)?.id),
      latest: account(entries.at(-1)?.id || snap[0]?.id),
      issue: snapshots.issue,
      snapshots: snap.map(({ id, ...s }) => ({ ...s, account: account(id) })),
    }
  }
  return {
    accounts,
    async usage() {
      const [app, cli, acct] = await Promise.all([historical('app'), historical('cli'), accounts()])
      const files = [app, cli].map(({ updated, issue, data }, i) => ({
        channel: i ? 'cli' : 'app',
        updated,
        issue,
        count: data?.length ?? 0,
      }))
      const events = [],
        seen = new Set()
      for (const { owner, observation, ...r } of [...(app.data || []), ...(cli.data || [])]) {
        if (observation && seen.has(observation)) continue
        if (observation) seen.add(observation)
        events.push({ ...r, account: acct.forTime(r.at, owner) })
      }
      return { files, events, latest: acct.latest, snapshots: acct.snapshots }
    },
  }
}
