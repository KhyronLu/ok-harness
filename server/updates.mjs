import pkg from '../package.json' with { type: 'json' }
import { newer } from './service.mjs'

// Asks GitHub for the newest published version number, at most once a day. The
// request carries nothing about this computer, and nothing is downloaded.
const feed = 'https://api.github.com/repos/KhyronLu/ok-harness/releases/latest'
const page = 'https://github.com/KhyronLu/ok-harness/releases/tag/v'
const day = 24 * 60 * 60 * 1000
const key = 'release'

export function updates(s, { current = pkg.version, get = fetch, changed = () => {}, auto = true } = {}) {
  let timer
  const saved = () => s.get(key) || {}
  const save = (patch) => {
    s.set(key, { ...saved(), ...patch })
    changed()
  }
  const enabled = () => saved().off !== true
  const latest = () => (newer(saved().version, current) ? { version: saved().version, url: page + saved().version } : null)
  async function check() {
    try {
      const response = await get(feed, {
        redirect: 'error',
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ok-harness' },
        signal: AbortSignal.timeout(10000),
      })
      if (!response.ok) throw Error('status ' + response.status)
      const version = /^v(\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec((await response.json()).tag_name)?.[1]
      if (!version) throw Error('unexpected version')
      save({ version, at: Date.now(), tried: Date.now() })
      return true
    } catch {
      save({ tried: Date.now() })
      return false
    }
  }
  async function tick() {
    const { at = 0, tried = 0 } = saved()
    if (enabled() && Date.now() - at > day && Date.now() - tried > day / 8) await check()
  }
  return {
    start() {
      if (!auto) return
      const next = (wait) => {
        timer = setTimeout(() => void tick().catch(() => {}).then(() => next(60 * 60 * 1000)), wait).unref()
      }
      next(15000)
    },
    stop: () => clearTimeout(timer),
    // What the page shows: a newer version the user has not dismissed.
    notice: () => (enabled() && latest() && saved().skipped !== latest().version ? latest() : null),
    status: () => ({ current, enabled: enabled(), latest: latest(), checked: saved().at || 0 }),
    async change(a) {
      if (typeof a.enabled === 'boolean') save({ off: !a.enabled })
      if (typeof a.skip === 'string' && a.skip === latest()?.version) save({ skipped: a.skip })
      const ok = a.check === true ? await check() : true
      return { ...this.status(), failed: !ok }
    },
  }
}
