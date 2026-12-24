import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// What identifies the files a service was started from. Replacing the app
// changes it even when the version number stays the same.
export function buildOf(file, dist, version) {
  const hash = createHash('sha256').update(version)
  for (const path of [file, join(dist, 'index.html')])
    try {
      hash.update(readFileSync(path))
    } catch {}
  return hash.digest('hex').slice(0, 32)
}
export function newer(a, b) {
  const [x, y] = [a, b].map((v) => String(v || '').split('.').map((n) => parseInt(n, 10) || 0))
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}
// Opening the app replaces a service left over from the files that used to be
// in the same place, or from an older version elsewhere. A second, older copy
// never takes over a newer service. Services up to 0.8.1 report no build.
export const replaces = (self, running) =>
  !running.build ||
  (running.build !== self.build && (running.place === self.place || newer(self.version, running.version)))

// Who answers on our port: this user's service, nobody, or something else.
// 'silent' means a listener that did not answer in time.
export async function probe(url, challenge, proof) {
  let response
  try {
    response = await fetch(url + '/health/' + challenge, { redirect: 'manual', signal: AbortSignal.timeout(1000) })
  } catch (err) {
    return { state: err.cause?.code === 'ECONNREFUSED' ? 'free' : 'silent' }
  }
  const body = await response.json().catch(() => null)
  return response.ok && body?.proof === proof ? { ...body, state: 'ours' } : { state: 'taken' }
}
// The name of the program on a port, when macOS lets us see it.
export const holder = (port) =>
  process.platform !== 'darwin'
    ? Promise.resolve('')
    : new Promise((resolve) =>
        execFile('/usr/sbin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-Fc'], { timeout: 3000 }, (_, out) =>
          resolve(/^c(.{1,60})$/m.exec(out || '')?.[1] || ''),
        ),
      )

// A crashed service is started again a few times, waiting longer each time,
// then left alone: a service that cannot run must not restart forever.
const span = 10 * 60 * 1000
export const most = 3
export const backoff = (n) => 1000 * 2 ** n
export const recent = (times, now = Date.now()) => times.filter((t) => t > now - span && t <= now)
export const restarts = (env = process.env) => recent((env.OKH_RESTARTS || '').split(',').map(Number))
export function background(file, env = process.env) {
  const child = spawn(process.execPath, [file, '--background'], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    cwd: dirname(file),
    env,
  })
  child.on('error', () => {})
  child.unref()
  return child
}
// Runs in the relay process, which outlives a service that crashed.
export async function revive(file) {
  const before = restarts()
  if (before.length >= most) return false
  await delay(backoff(before.length))
  background(file, { ...process.env, OKH_RESTARTS: [...before, Date.now()].join(',') })
  return true
}
