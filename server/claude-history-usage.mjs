// Opt-in local history. Different transcript branches and multiple content
// blocks can repeat the same response. Keep only numerical metadata in RAM.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { dir, regular, openFile, jsonLines } from './history-files.mjs'
import { codeUsage } from './claude-code.mjs'
import { hash } from './store.mjs'
import { alias, label, count, numbers } from './usage-events.mjs'

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const match = (buf) => buf.includes('"usage"') && buf.includes('"assistant"')
async function desktopIds(home) {
  const known = new Set()
  const root = join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions')
  for (const org of await dir(root)) {
    if (!org.isDirectory() || !uuid.test(org.name)) continue
    for (const acct of await dir(join(root, org.name))) {
      if (!acct.isDirectory() || !uuid.test(acct.name)) continue
      const base = join(root, org.name, acct.name)
      for (const f of await dir(base)) {
        if (
          !f.isFile() ||
          !f.name.startsWith('local_') ||
          !f.name.endsWith('.json') ||
          !uuid.test(f.name.slice(6, -5))
        )
          continue
        const path = join(base, f.name)
        try {
          if (!((await regular(path))?.size <= 4 * 1024 * 1024)) continue
          const handle = await openFile(path)
          try {
            const id = JSON.parse(await handle.readFile('utf8')).cliSessionId
            if (uuid.test(id)) known.add(id)
          } finally {
            await handle.close()
          }
        } catch {
          /* A missing Desktop index only changes the source label. */
        }
      }
    }
  }
  return known
}
async function* files(home) {
  const root = join(home, '.claude', 'projects')
  for (const project of await dir(root)) {
    if (!project.isDirectory()) continue
    const base = join(root, project.name)
    for (const f of await dir(base)) {
      if (f.isFile() && f.name.endsWith('.jsonl') && uuid.test(f.name.slice(0, -6))) {
        yield { path: join(base, f.name), parent: f.name.slice(0, -6) }
      } else if (f.isDirectory() && uuid.test(f.name)) {
        const sub = join(base, f.name, 'subagents')
        for (const child of await dir(sub))
          if (child.isFile() && /^agent-[\w-]+\.jsonl$/.test(child.name))
            yield { path: join(sub, child.name), parent: f.name, child: true }
      }
    }
  }
}
const better = (x, y) =>
  !y ||
  x.complete > y.complete ||
  (x.complete === y.complete &&
    (x.original > y.original ||
      (x.original === y.original &&
        (x.event.output > y.event.output || (x.event.output === y.event.output && x.event.at < y.event.at)))))
async function read({ path, parent, child }) {
  const map = new Map()
  for await (const row of jsonLines(path, match)) {
    const m = row.message
    if (row.type !== 'assistant' || !m?.usage || !uuid.test(row.sessionId)) continue
    const id = row.requestId || m.id
    if (typeof id !== 'string' || !id || id.length > 300) continue
    const model = label(m.model)
    if (!/^claude-[a-z0-9.-]+$/i.test(model)) continue
    const at = Date.parse(row.timestamp)
    const u = codeUsage(m.usage)
    if (!Number.isSafeInteger(at) || at < 1e12 || !u || count(u.input) === null || count(u.output) === null)
      continue
    const key = hash('cc:' + id)
    // Some forked copies preserve stop_reason but replace ALL usage fields
    // with zero. A real warm request may have zero uncached input. Only the
    // all-zero placeholder is unknown, and any measured copy takes priority.
    const measured = u.input + u.output > 0
    const sub = child || row.isSidechain === true
    const entry = {
      original: Number(row.sessionId === parent),
      complete: 2 * Number(measured) + Number(!!m.stop_reason),
      owner: row.sessionId,
      event: {
        at,
        session: alias('claude', sub ? row.sessionId + ':' + (row.agentId || 'child') : row.sessionId),
        channel: sub ? 'subagent' : 'cli',
        provider: 'Claude Code',
        model,
        phase: 'chat',
        unit: 'request',
        source: 'Claude Code',
        status:
          row.isApiErrorMessage || m.stop_reason === 'error'
            ? 'error'
            : m.stop_reason
              ? 'success'
              : 'unknown',
        ...numbers(measured ? { ...u, reasoning: m.usage.output_tokens_details?.thinking_tokens } : {}),
      },
    }
    if (better(entry, map.get(key))) map.set(key, entry)
  }
  return map
}
export function claudeArchive(home = homedir()) {
  let cache = new Map(),
    pending
  async function scan() {
    const root = await realpath(home).catch(() => null)
    if (!root) return { events: [], files: 0, skipped: 0 }
    const known = await desktopIds(root)
    const next = new Map(),
      merged = new Map()
    let skipped = 0
    for await (const file of files(root)) {
      const { path } = file
      try {
        const st = await regular(path)
        if (!st) {
          skipped++
          continue
        }
        const version = [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':')
        const old = cache.get(path)
        const values = old?.version === version ? old.values : await read(file)
        next.set(path, { version, values })
        for (const [k, item] of values) if (better(item, merged.get(k))) merged.set(k, item)
      } catch {
        skipped++
      }
    }
    cache = next
    const events = Array.from(merged.values(), ({ event, owner }) => ({
      ...event,
      channel: event.channel === 'cli' && known.has(owner) ? 'claudeDesktop' : event.channel,
    }))
    return { events, files: cache.size, skipped }
  }
  return () =>
    (pending ??= scan().finally(() => {
      pending = null
    }))
}
