// Check exact Git objects. No network, no reading working-tree secrets, and
// never echo a match, pathname, diff, or the scanner's diagnostic content.
import { execFileSync, spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const denies =
  /(?:^|\/)(?:\.env(?:\.|$)|\.(?:ssh|codex|claude(?:\.json)?|gemini|basic-memory|dsh|orca|gnupg|npmrc|netrc|auth)(?:$|\/)|(?:private|basic-memory|build|dist|node_modules|captures|attachments|screenshots|replay-(?:data|results))\/|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|[^/]*(?:secret|credential|oauth|token|cookie|^auth)[^/]*\.(?:json|ya?ml|txt|toml|log|ini)$)|(?:^|\/)auth\.json$|\.(?:db|sqlite)[^/]*$|\.(?:p8|pfx|p12|pem|key|har|log|trace|session|jsonl|ndjson|zip|tgz|dmg|bundle|keychain-db)$|\.private\./i
const rules = [
  [
    'account files',
    /(?:^|[^\\\w])(?:\/Users\/[a-z0-9._-]+\/|\/home\/[a-z0-9._-]+\/|[A-Z]:[\\/]Users[\\/][^\\/\s]+[\\/])/i,
  ],
  [
    'provider token',
    /(?:\b(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|ya29\.|glpat-|xox[baprs]-)[a-zA-Z0-9_.-]{18,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----)/,
  ],
  [
    'web credential',
    /(?:eyJ[\w-]{9,}\.eyJ[\w-]{8,}\.[\w-]{8,}|(?:https?|ssh):\/\/[^/\s:@]+:[^/\s@]+@|Bearer\s+[a-z0-9_+./=-]{20,}|(?:__Host-)?okhp?=[\w-]{24,}|\/phone\/#[\w-]{24,}|127\.0\.0\.1:\d+\/#[\w-]{24,})/i,
  ],
  [
    'literal credential',
    /(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|cookie|session[_-]?id|webhook[_-]?key|authorization|id[_-]?token|api[_-]?token)["']?\s*[:=]\s*["'](?:bearer )?[a-z0-9.+/_=:-]{12,}["']/i,
  ],
  [
    'environment secret',
    /^\s*(?:export\s+)?[A-Z0-9_]*(?:KEY|TOKEN|PASSWORD|SECRET)\s*=\s*[a-zA-Z0-9+/_.=-]{14,}\s*$/m,
  ],
]
export function problem(path, buf, mode = '100644') {
  if (denies.test(path)) return 'unpublishable local file'
  if (!['100644', '100755'].includes(mode)) return 'link or external tree'
  if (buf.length > 6 * 1024 * 1024) return 'oversized file'
  if (buf.includes(0)) {
    if (
      !/^(?:mac\/Icon|public\/phone\/icon|docs\/[a-z0-9-]+)\.png$/.test(path) ||
      buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      buf.subarray(-8).toString('hex') !== '49454e44ae426082'
    )
      return 'unexpected binary'
    return null // A human must review rendered screenshots separately.
  }
  const str = buf.toString('utf8')
  return rules.find(([, pattern]) => pattern.test(str))?.[0] || null
}
const cwd = resolve(import.meta.dirname, '..')
function git(...args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 })
}
function inspect() {
  const commits = git('rev-list', 'HEAD').toString().trim().split('\n')
  const seen = new Set()
  const warnings = new Set()
  const images = new Set()
  function scan(lines, stage = false) {
    for (const row of lines.toString().split('\0')) {
      if (!row) continue
      const parts = row.slice(0, row.indexOf('\t')).split(' ')
      const file = row.slice(row.indexOf('\t') + 1)
      const oid = parts[stage ? 1 : 2]
      const key = parts[0] + ':' + oid + ':' + file
      if (seen.has(key)) continue
      seen.add(key)
      if (stage && parts[2] !== '0') throw Error('Unresolved Git index')
      const buf = git('cat-file', 'blob', oid)
      const issue = problem(file, buf, parts[0])
      if (issue) warnings.add(issue + ' · blob ' + oid.slice(0, 12))
      if (buf.includes(0)) images.add(oid)
    }
  }
  scan(git('ls-files', '--stage', '-z'), true)
  for (const rev of commits) {
    scan(git('ls-tree', '-r', '-z', rev))
    const why = problem('commit', git('show', '-s', '--format=%B', rev))
    if (why) warnings.add(why + ' · commit ' + rev.slice(0, 12))
  }
  if (warnings.size) {
    for (const w of warnings) console.error(w)
    throw Error('Remove private material from the proposed publication before retrying.')
  }
  console.log(
    'Checked Git index and ' +
      commits.length +
      ' commits, ' +
      seen.size +
      ' file versions. Visually review ' +
      images.size +
      ' image versions.',
  )
  if (process.argv.includes('--strict')) {
    if (git('rev-parse', '--is-shallow-repository').toString().trim() !== 'false')
      throw Error('Use a full clone for release checks.')
    for (const opt of ['--staged', '--log-opts=HEAD --full-history']) {
      const result = spawnSync(
        process.env.GITLEAKS || 'gitleaks',
        ['git', '--redact=100', '--no-banner', opt, '.'],
        { cwd, stdio: 'ignore' },
      )
      if (result.status !== 0)
        throw Error(
          result.error?.code === 'ENOENT'
            ? 'Install Gitleaks to run release checks.'
            : 'Gitleaks flagged content or could not complete the scan. Check locally with redaction.',
        )
    }
    console.log('Gitleaks checked the staged changes and history through HEAD.')
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    inspect()
  } catch (e) {
    console.error(e.cmd ? 'Git object check failed.' : e.message)
    process.exitCode = 1
  }
}
