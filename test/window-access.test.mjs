import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { test } from 'node:test'
import { windowPermissions } from '../server/window-access.mjs'

test('check each Mac helper without requesting access or inspecting any window', async () => {
  const calls = []
  const result = await windowPermissions(async (source, native, input) => {
    const name = basename(native)
    assert.equal(basename(source), name + '.swift')
    calls.push([name, input])
    if (name === 'GrokBridge') throw Error('private path')
    return { trusted: name === 'GeminiBridge', title: 'private content' }
  })
  assert.deepEqual(calls, [
    ['PhoneBridge', { command: 'permissionStatus' }],
    ['GeminiBridge', { action: 'permissionStatus' }],
    ['GrokBridge', { action: 'permissionStatus' }],
  ])
  assert.deepEqual(result, { antigravity: false, gemini: true, grok: null })
  for (const bad of [{ error: 'helper' }, { trusted: 'false' }, undefined]) {
    assert.deepEqual(await windowPermissions(async () => bad), { antigravity: null, gemini: null, grok: null })
  }
})
