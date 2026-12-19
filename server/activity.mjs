// Local display only. Never serialize a whole CLI packet or build a prompt
// from this list. Tool input/output, environment, process IDs and thoughts
// are not progress messages. Only known command tokens may cross the boundary.
const executables = new Set(
  'git npm npx yarn pnpm bun node deno python python3 pip pip3 uv cargo rustc go swift swiftc xcodebuild xcrun clang gcc make cmake ninja adb ffmpeg magick convert ruby java gradle docker curl wget ssh scp rsync open cat head tail rg grep find fd sed awk ls pwd du wc cut tr sort uniq diff cmp file stat jq plutil xxd ps printf echo test mkdir touch mv cp rm cd bash sh zsh fish env which whoami uname date pytest vitest eslint prettier tsc vite codesign orca basic-memory gh findmnt pwd realpath otool strings scp rsync identify convert tree sips plutil exiftool ffprobe ssh-add brew softwareupdate caffeinate uname clang++ xargs'.split(
    ' ',
  ),
)
const argumentsShown = new Set(
  'status diff log show branch rev-parse remote fetch pull push checkout switch worktree config add commit restore reset tag ls-files describe merge-base for-each-ref HEAD HEAD~1 origin main master install run dev build start lint format test test:ui test:mac test:quality ci audit version init list check clean build test release all shell devices getprop push pull exec ls readlink - -- . .. '.split(
    ' ',
  ),
)
const sensitive =
  /auth|oauth|cookie|session|bearer|credentials?|private|password|passwd|secret|token|api[_.-]?key|\.env\b|id_rsa|\.pem\b|keychain|[A-Za-z0-9_-]{32}/i
const safeFile =
  /^(?:[\w-]{1,32}\/){0,6}[\w.-]{1,60}\.(?:md|py|sh|js|mjs|cjs|jsx|json|ts|tsx|html|css|txt|rs|go|swift|c|cpp|h|jpg|png|webp|yaml|toml|csv|log|lock)$/i
function fileLabel(name) {
  if (typeof name !== 'string' || sensitive.test(name) || name.length > 1024) return
  const f = name.startsWith('/') || name.includes('..') ? name.split('/').at(-1) : name.replace(/^\.\//, '')
  if (safeFile.test(f)) return f
}
export function commandLabel(raw) {
  if (typeof raw !== 'string') return
  const first = raw
    .slice(0, 2048)
    .trim()
    .replace(/^(?:\/\S+\/)?(?:ba|z|fi)?sh\s+-[il]*c\s+['"]?/, '')
  // Skip common shell setup prefixes, never evaluate them or expose values.
  const setup = first.split(/[;\n]|&&/).slice(0, 8)
  const real = setup.findIndex((p) => !/^(?:[A-Za-z_]\w*=|export\b|umask\b|set\s+-|cd\s+|$)/.test(p.trim()))
  const surface = real > 0 ? setup.slice(real).join(';').trim() : first
  const parts = surface
    .split(/[\n\r;&|<>]/, 1)[0]
    .trim()
    .replace(/['"]$/, '')
    .split(/\s+/)
  const program = parts
    .shift()
    .replace(/^['"]|['"]$/g, '')
    .split('/')
    .at(-1)
  if (!executables.has(program)) return /(?:^|\/)\w*sh\s+-[il]*c\s+/.test(raw) ? 'Shell …' : undefined
  const out = [program]
  for (const a of parts.slice(0, 14)) {
    if (
      /^-(?:[ec]|Command)$/.test(a) &&
      ['node', 'bun', 'deno', 'python', 'python3', 'bash', 'sh', 'zsh', 'ruby'].includes(program)
    ) {
      out.push(a, '…')
      break
    }
    const token =
      !sensitive.test(a) &&
      (argumentsShown.has(a) ||
        /^-[a-zA-Z]{1,3}$|^--(?:short|stat|oneline|version|help|check|cached|test|files|all|json|no-pager|format|list|name-only|dry-run)$/.test(
          a,
        ))
        ? a
        : fileLabel(a)
    if (token) out.push(token)
    else if (out.at(-1) !== '…') out.push('…')
  }
  if ((parts.length > 14 || /[\n\r;&|<>]/.test(first)) && out.at(-1) !== '…') out.push('…')
  return ((real > 0 ? '… · ' : '') + out.join(' ')).slice(0, 180)
}
function labelFor(kind, item) {
  if (kind === 'execute') return commandLabel(item.command)
  if (kind === 'read' || kind === 'edit') return fileLabel(item.path || item.changes?.[0]?.path)
  if (kind === 'mcp' && /^[\w.-]{1,60}$/.test(item.tool || '') && !sensitive.test(item.tool)) return item.tool
}

export function publicText(raw) {
  if (typeof raw !== 'string') return ''
  const text = raw.slice(0, 8192).trim()
  if (
    !text ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|<(?:thinking|analysis|system-reminder|reasoning)\b/i.test(text)
  )
    return ''
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e]/g, '')
    .replace(/(?:https?|ssh):\/\/\S+/gi, '[链接]')
    .replace(
      /(?:^|\s)(?:[\w-]*(?:api[_-]?key|token|passw(?:or)?d|secret|cookie|authorization|credential)[\w-]*["']?\s*[:=]|bearer\s+)[^\n]*/gi,
      ' [已隐藏]',
    )
    .replace(/(?:sk-|gh[pousr]_|github_pat_|xox[a-z]-|AIza)[A-Za-z0-9._-]{6,}|[\w+./=-]{40,}/gi, '[已隐藏]')
    .replace(/\/Users\/[^/\s]+/g, '~')
    .slice(0, 3000)
}
// Keep a short timeline separate from the aggregate metrics. A completion
// updates the original row even when the provider finished calls out of order.
export function activityLog(limit = 800) {
  const items = [],
    byId = new Map()
  let skipped = 0,
    serial = 0,
    chars = 0
  function append(item, id) {
    if (id) byId.set(id, item)
    item.index = ++serial
    items.push(item)
    chars += item.text?.length || 0
    while (items.length > limit || chars > 64000) {
      const old = items.shift()
      chars -= old.text?.length || 0
      skipped++
      for (const [key, val] of byId)
        if (val === old) {
          byId.delete(key)
          break
        }
    }
  }
  return {
    tool(id, kind, state, item = {}, elapsed, knownLabel) {
      let row = byId.get(id)
      if (!row) {
        row = { type: 'tool' }
        append(row, id)
      }
      row.kind = kind
      row.state = state
      row.label = knownLabel || labelFor(kind, item) || row.label
      const ms = item.durationMs ?? elapsed
      if (Number.isSafeInteger(ms) && ms >= 0) row.durationMs = ms
      if (kind === 'execute' && Number.isSafeInteger(item.exitCode)) row.exitCode = item.exitCode
    },
    note(raw) {
      const text = publicText(raw)
      if (!text || items.at(-1)?.text === text) return false
      append({ type: 'note', text })
      return true
    },
    compact(id, finished) {
      const previous = id && byId.get(id)
      const state = finished ? 'completed' : 'running'
      if (previous?.type === 'compact') previous.state = state
      else append({ type: 'compact', state }, id)
    },
    read(final = false) {
      if (!items.length) return
      return {
        skipped,
        steps: items.map((x) => (final && x.state === 'running' ? { ...x, state: 'unknown' } : { ...x })),
      }
    },
  }
}
