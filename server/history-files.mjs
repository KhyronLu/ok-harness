import { windows, windowsPath, samePath } from './windows.mjs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { constants } from 'node:fs'
import { open, realpath, lstat, readdir } from 'node:fs/promises'
export function claudeSessions(home) {
  if (!windows) return join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions')
  const roaming = samePath(home, homedir()) && windowsPath(process.env.APPDATA)
  return join(roaming || join(home, 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions')
}

export async function dir(path) {
  if (!samePath(await realpath(path).catch(() => null), path)) return []
  return readdir(path, { withFileTypes: true }).catch(() => [])
}
export async function regular(path) {
  if (!samePath(await realpath(path).catch(() => null), path)) return
  const st = await lstat(path).catch(() => null)
  return st?.isFile() ? st : null
}
export async function openFile(path) {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  if (!(await f.stat()).isFile()) {
    await f.close()
    throw Error('记录不可用')
  }
  return f
}
// Bound individual records so a large image or tool dump cannot exhaust
// memory. Every file is closed even when listing only its first visible turn.
export async function* jsonLines(path, match) {
  const f = await openFile(path)
  try {
    const max = 8 * 1024 * 1024
    let data = Buffer.alloc(0),
      skipping = false
    for await (const chunk of f.createReadStream({ autoClose: false, highWaterMark: 256 * 1024 })) {
      data = data.length ? Buffer.concat([data, chunk]) : chunk
      for (;;) {
        const lf = data.indexOf(10)
        if (lf < 0) break
        const buf = data.subarray(0, lf)
        data = data.subarray(lf + 1)
        if (!skipping && buf.length <= max && (!match || match(buf))) {
          try {
            const o = JSON.parse(buf.toString())
            if (o && typeof o === 'object') yield o
          } catch {}
        }
        skipping = false
      }
      if (skipping || data.length > max) {
        skipping = true
        data = Buffer.alloc(0)
      }
    }
    if (data.length && !skipping && (!match || match(data))) {
      try {
        const o = JSON.parse(data.toString())
        if (o && typeof o === 'object') yield o
      } catch {}
    }
  } finally {
    await f.close()
  }
}

// Private change hint. Do not serialize paths into the room or the API.
export async function fileVersion(path, st) {
  st ??= await regular(path)
  if (st) return { path, version: [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':') }
}
