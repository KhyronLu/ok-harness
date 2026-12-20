// Local display only. Never serialize a whole CLI packet or build a prompt
// from this list. Tool input/output, environment, process IDs and thoughts
// are not progress messages. Only known command tokens may cross the boundary.
const executables = new Set(
  'git npm npx yarn pnpm bun node deno python python3 pip pip3 uv cargo rustc go swift swiftc xcodebuild xcrun clang gcc make cmake ninja adb ffmpeg magick convert ruby java gradle docker curl wget ssh scp rsync open cat head tail rg grep find fd sed awk ls pwd du wc cut tr sort uniq diff cmp file stat jq plutil xxd ps printf echo test mkdir touch mv cp rm cd bash sh zsh fish env which whoami uname date pytest vitest eslint prettier tsc vite codesign orca basic-memory gh findmnt pwd realpath otool strings scp rsync identify convert tree sips plutil exiftool ffprobe ssh-add brew softwareupdate caffeinate uname clang++ xargs codex agy claude mktemp pgrep pkill lsof kill killall nl perl mdfind mdls osascript sqlite3 defaults launchctl tar unzip zip gzip gunzip shasum md5 sleep tee basename dirname seq apply_patch column less ditto hdiutil sw_vers lipo nm install_name_tool pod xcodegen swiftlint swiftformat ruff black mypy flake8 jest playwright tsx esbuild rollup webpack turbo nx lerna rake bundle gem mvn kotlinc javac dotnet php composer lua luajit R Rscript julia zig nim elixir mix erl iex dart flutter kubectl helm terraform ansible aws gcloud az firebase vercel netlify wrangler supabase sqlite psql mysql redis-cli mongosh time timeout'.split(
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
  name = name.replaceAll('\\', '/').replace(/^[a-z]:\//i, '/')
  const f = name.startsWith('/') || name.includes('..') ? name.split('/').at(-1) : name.replace(/^\.\//, '')
  if (safeFile.test(f)) return f
}
// Keep each quoted argument together. Only a whole, allowlisted filename
// may survive quoting, never a filename-like fragment inside a sentence.
function simpleCommands(src) {
  const out = []
  let cur = '',
    quote = null,
    redirect = false,
    more = false
  for (let i = 0; i < src.length && out.length < 12; i++) {
    const ch = src[i]
    if (quote) {
      if (!redirect) cur += /\s/.test(ch) ? '…' : ch
      if (ch === quote) quote = null
      else if (ch === '\\' && quote === '"' && i + 1 < src.length) {
        i++
        if (!redirect) cur += '…'
      }
      continue
    }
    if (ch === '#' && (!i || /[\s;|&]/.test(src[i - 1]))) {
      const end = src.indexOf('\n', i)
      if (end < 0) break
      i = end - 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      if (!redirect) cur += ch
      continue
    }
    if (ch === '\\') {
      if (!redirect) cur += '…'
      i++
      continue
    }
    if (ch === '<' && src[i + 1] === '<') {
      more = true
      break
    }
    if (ch === '&' && src[i + 1] === '>') {
      redirect = true
      i++
      continue
    }
    if (';\n\r|&'.includes(ch)) {
      out.push(cur)
      cur = ''
      redirect = false
      while (i + 1 < src.length && ';\n\r|&'.includes(src[i + 1])) i++
      continue
    }
    if (ch === '>' || ch === '<') {
      redirect = true
      cur = cur.replace(/(^|\s)\d$/, '$1') // 2>file, 2>&1
      if (src[i + 1] === '&') i++
    } else if (!redirect || /\s/.test(ch)) {
      if (redirect && /\s/.test(ch) && cur.trim() && !/[<>]\s*$/.test(src.slice(0, i))) redirect = false
      if (!redirect) cur += ch
    }
  }
  if (cur.trim()) out.push(cur)
  return { parts: out.map((p) => p.trim()).filter(Boolean), more: more || out.length >= 12 }
}
const shellWords = new Set(['for', 'while', 'until', 'if', 'case', 'select', 'function'])
const interpreters = ['node', 'bun', 'deno', 'python', 'python3', 'bash', 'sh', 'zsh', 'ruby', 'perl', 'osascript']
function simpleLabel(part) {
  const words = part
    .split(/\s+/)
    .map((w) => w.replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
  while (/^(?:do|then|else|elif|time|command|exec|nohup|sudo|!|\{|\()$/.test(words[0])) words.shift()
  while (/^[A-Za-z_]\w*=/.test(words[0] || '')) words.shift()
  if (!words.length || /^(?:done|fi|esac|\}|\)|cd|export|umask|set|true|:|wait)$/.test(words[0])) return null
  const program = words.shift().split('/').at(-1).replace(/\.(exe|cmd)$/i, '')
  if (shellWords.has(program)) return program + ' …'
  // Program names come from a fixed list: an unknown word may be anything.
  if (!executables.has(program)) return '…'
  if (program === 'echo' || program === 'printf') return words.length ? program + ' …' : program
  const out = [program]
  for (const a of words.slice(0, 14)) {
    if (/^-(?:[ec]|Command)$/.test(a) && interpreters.includes(program)) {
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
  if (words.length > 14 && out.at(-1) !== '…') out.push('…')
  return out.join(' ')
}
// The script of `zsh -lc <word>`: one shell word, possibly built from several
// quoted pieces such as 'a'"b". Only unquotes, never expands anything.
// Long commands arrive cut off, so an unclosed quote ends the word.
function shellWord(src) {
  let out = '',
    i = 0
  while (i < src.length && !/\s/.test(src[i])) {
    const ch = src[i]
    if (ch === "'") {
      const end = src.indexOf("'", i + 1)
      out += src.slice(i + 1, end < 0 ? undefined : end)
      i = end < 0 ? src.length : end + 1
    } else if (ch === '"') {
      i++
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && '"\\$`\n'.includes(src[i + 1])) i++
        out += src[i++]
      }
      i++
    } else if (ch === '\\') {
      out += src[i + 1] ?? ''
      i += 2
    } else out += src[i++]
  }
  return out // a long command may be cut inside a quote: keep what was read
}
export function commandLabel(raw) {
  if (typeof raw !== 'string') return
  let src = raw.slice(0, 4096).trim()
  // Only unwrap a plain Windows command. Encoded scripts, environment
  // values and free-form command arguments are never decoded for display.
  const win = src.match(/^"?(?:[A-Z]:[\\/][^"\r\n]*[\\/])?(?:(?:powershell|pwsh)(?:\.exe)?"?(?:\s+-(?:NoProfile|NonInteractive|NoLogo))*\s+-(?:Command|c)|cmd(?:\.exe)?"?(?:\s+\/[ds])*\s+\/c)\s+/i)
  const shell = win || src.match(/^(?:\/\S+\/)?(?:ba|z|fi)?sh\s+-[il]*c\s+/)
  const body = shell && src.slice(shell[0].length)
  const wrapped = shell && (win && !/^['"]/.test(body) ? body : shellWord(body))
  if (wrapped != null) src = wrapped
  const { parts, more } = simpleCommands(src)
  const labels = []
  let hidden = more
  for (const part of parts) {
    const label = simpleLabel(part)
    if (!label) continue
    if (labels.length === 3) {
      hidden = true
      break
    }
    if (labels.at(-1) !== label) labels.push(label)
  }
  if (!labels.some((l) => l !== '…')) return shell ? 'Shell …' : undefined
  let text = labels.join(' · ')
  if (hidden && !text.endsWith('…')) text += ' …'
  return text.slice(0, 180)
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
