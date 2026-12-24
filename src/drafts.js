// Unsent text survives a reload, a crashed page or an app update. It stays in
// this browser's own storage. Attachments are only kept while the page is open.
const prefix = 'draft:'
const age = 30 * 24 * 60 * 60 * 1000
const live = new Map()
const timers = new Map()

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(prefix + key))
  } catch {
    return null
  }
}
function write(key) {
  clearTimeout(timers.get(key))
  timers.delete(key)
  const { files, ...draft } = live.get(key) || {}
  try {
    if (!draft.text?.trim() && !draft.quotes?.length) localStorage.removeItem(prefix + key)
    else
      localStorage.setItem(
        prefix + key,
        JSON.stringify({ ...draft, ...(files?.length ? { lost: files.length } : {}), at: Date.now() }),
      )
  } catch {
    // Storage may be full or blocked. The draft still works in this page.
  }
}
export const drafts = {
  get(key) {
    if (!live.has(key)) {
      const saved = read(key)
      if (saved) live.set(key, saved)
    }
    return live.get(key)
  },
  set(key, value) {
    live.set(key, value)
    clearTimeout(timers.get(key))
    timers.set(key, setTimeout(() => write(key), 250))
  },
  delete(key) {
    live.delete(key)
    write(key)
  },
}
export function flushDrafts() {
  for (const key of [...timers.keys()]) write(key)
}
export function clearDrafts() {
  for (const id of timers.values()) clearTimeout(id)
  timers.clear()
  live.clear()
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key)
}
try {
  for (const key of Object.keys(localStorage))
    if (key.startsWith(prefix) && !(read(key.slice(prefix.length))?.at > Date.now() - age)) localStorage.removeItem(key)
} catch {}
window.addEventListener('pagehide', flushDrafts)
document.addEventListener('visibilitychange', () => document.hidden && flushDrafts())
