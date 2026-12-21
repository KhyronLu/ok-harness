// Exercise both complete suites in a fresh home with a recording executable.
// Keep the log path in the shim itself, even when a child sanitizes its env.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, delimiter } from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const root = mkdtempSync(join(tmpdir(), 'okh-migration-'))
const log = join(root, 'called')
const bin = join(root, 'bin')
const win = process.platform === 'win32'
try {
  mkdirSync(bin)
  writeFileSync(log, '')
  writeFileSync(
    join(bin, win ? 'orca.cmd' : 'orca'),
    win
      ? '@echo called >> "%~dp0..\\called"\r\n@exit /b 1\r\n'
      : '#!/bin/sh\necho called >> "$(dirname "$0")/../called"\nexit 1\n',
    { mode: 0o755 },
  )
  const env = { ...process.env, OKH_HOME: join(root, 'home'), PATH: bin + delimiter + process.env.PATH }
  for (const args of [['test'], ['run', 'test:ui']]) {
    const run = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { env, stdio: 'inherit' })
    const calls = readFileSync(log, 'utf8').trim().split(/\s+/).filter(Boolean).length
    console.log('Legacy executable calls:', calls)
    assert.equal(calls, 0)
    assert.equal(run.status, 0)
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
