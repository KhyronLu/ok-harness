import { appServer } from './codex.mjs'
import { label, number, count } from './usage-events.mjs'

// Explicitly project the public rate-limit fields. In particular, the server
// can also return an accountId, plan, credits and other account metadata.
export function codexWindows(data) {
  const groups = data?.rateLimitsByLimitId
  const list = groups && Object.keys(groups).length ? Object.values(groups) : [data?.rateLimits]
  return list.slice(0, 32).flatMap((group) =>
    [group?.primary, group?.secondary].flatMap((w, i) => {
      if (!w) return []
      const minutes = count(w.windowDurationMins),
        used = number(w.usedPercent)
      const reset = count(w.resetsAt)
      return [
        {
          group: label(group.limitName || group.limitId, 'Codex'),
          window:
            minutes === 10080
              ? 'weekly'
              : minutes && minutes % 60 === 0
                ? minutes / 60 + 'h'
                : minutes
                  ? minutes + 'm'
                  : i
                    ? 'secondary'
                    : 'primary',
          remaining: used == null ? null : Math.max(0, 100 - used),
          reset: reset && reset > 1e9 && reset < 1e10 ? reset * 1000 : null,
        },
      ]
    }),
  )
}
export function quotaReader(
  pt,
  read = () => appServer((call) => call('account/rateLimits/read', {}), { timeout: 8000 }),
) {
  let cache, pending
  function codex(force) {
    if (pending) return pending
    if (cache && Date.now() - cache.at < (force ? 5000 : 60000)) return cache
    pending = Promise.resolve()
      .then(read)
      .then(codexWindows)
      .then((windows) => {
        if (!windows.length) throw Error()
        const observedAt = Date.now()
        return (cache = { at: observedAt, observedAt, windows })
      })
      .catch(
        () => (cache = { ...cache, at: Date.now(), issue: 'unavailable', windows: cache?.windows || [] }),
      )
      .finally(() => {
        pending = null
      })
    return pending
  }
  return async (force = false) => {
    const [agent, power] = await Promise.all([codex(force), pt.accounts()])
    return { codex: agent, snapshots: power.snapshots, latest: power.latest, issue: power.issue }
  }
}
