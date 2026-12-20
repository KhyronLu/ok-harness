import { test } from 'node:test'
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { rootCertificates } from 'node:tls'
import { verifySigner } from '../scripts/verify-signer.mjs'

// Use public fixture certificates for PEM parsing. The Keychain and OCSP responses are simulated.
const id = new X509Certificate(rootCertificates[1]).fingerprint.replaceAll(':', '')
function mock(kind, reject) {
  const calls = []
  function run(args) {
    calls.push(args)
    if (args[0] === 'find-identity') return '  1) ' + id + ' "' + kind + ': Example"'
    if (args[0] === 'find-certificate') return rootCertificates.slice(0, 2).join('\n')
    assert.equal(args[0], 'verify-cert')
    assert.equal(readFileSync(args[2], 'utf8').trim(), rootCertificates[1].trim())
    assert.deepEqual(args.slice(3), ['-p', 'codeSign', '-R', 'ocsp', '-R', 'require'])
    if (reject) throw Error(reject)
    return ''
  }
  return { calls, run }
}

test('distribution requires Developer ID and a verifiable leaf for the selected identity', () => {
  const dev = mock('Apple Development')
  for (const value of ['-', '', 'wrong', '0'.repeat(40), id]) assert.throws(() => verifySigner(value, true, dev.run))
  assert.ok(dev.calls.every(([name]) => name === 'find-identity'))
  const dist = mock('Developer ID Application')
  verifySigner(id.toLowerCase(), true, dist.run)
  assert.equal(dist.calls.length, 3)
  assert.equal(existsSync(dist.calls[2][2]), false)
})

test('revocation or an unavailable trust check blocks packaging even with a listed identity', () => {
  for (const error of ['revoked', 'offline']) {
    const dev = mock('Apple Development', error)
    assert.throws(() => verifySigner(id, false, dev.run), new RegExp(error))
    assert.equal(existsSync(dev.calls[2][2]), false)
  }
})
