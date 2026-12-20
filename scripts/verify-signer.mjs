import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function security(args) {
  const { status, stdout, stderr } = spawnSync('/usr/bin/security', args, {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (status !== 0) {
    if (/CSSMERR_TP_CERT_REVOKED|errSecCertificateRevoked/i.test(stdout + stderr))
      throw Error('Signing certificate revoked. Select another valid identity.')
    throw Error('Unable to confirm signing trust or revocation status. Check Keychain and network access.')
  }
  return stdout
}

// find-identity and codesign --verify alone can succeed with a revoked certificate.
// Resolve the exact leaf, never export a private key, and require a positive OCSP response.
export function verifySigner(fingerprint, distribution, run = security) {
  if (!/^[a-f\d]{40}$/i.test(fingerprint)) throw Error('Select a 40-digit certificate fingerprint.')
  const id = fingerprint.toUpperCase()
  const entry = run(['find-identity', '-v', '-p', 'codesigning'])
    .split('\n')
    .map((row) => row.match(/^\s*\d+\)\s+([A-F\d]{40})\s+"(Apple Development|Developer ID Application):/i))
    .find((match) => match?.[1].toUpperCase() === id)
  if (!entry) throw Error('Selected Apple signing identity unavailable or invalid.')
  if (distribution && entry[2] !== 'Developer ID Application')
    throw Error('Distribution requires a Developer ID Application certificate.')
  const pems = run(['find-certificate', '-a', '-p', '-c', entry[2] + ':'])
  const leaf = pems
    .match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)
    ?.find((pem) => new X509Certificate(pem).fingerprint.replaceAll(':', '') === id)
  if (!leaf) throw Error('Unable to resolve the selected signing certificate.')
  const dir = mkdtempSync(join(tmpdir(), 'okh-signer-'))
  try {
    const file = join(dir, 'leaf.pem')
    writeFileSync(file, leaf + '\n', { mode: 0o600 })
    run(['verify-cert', '-c', file, '-p', 'codeSign', '-R', 'ocsp', '-R', 'require'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    verifySigner(process.argv[2], process.argv[3] === '--distribution')
    console.log('Apple signing trust and revocation checks passed.')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
