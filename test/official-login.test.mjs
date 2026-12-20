import test from 'node:test'
import assert from 'node:assert/strict'
import { officialLogin } from '../server/official-login.mjs'

test('official logins only probe installed CLIs, never expose account output or replace a live login', async () => {
  const calls = []
  const accounts = officialLogin(
    (id) => id === 'codex',
    async (...args) => {
      calls.push(args)
      return 0
    },
  )
  assert.deepEqual(await accounts.list(), { codex: 'connected', antigravity: 'missing' })
  await assert.rejects(accounts.login('codex'), /已检测/)
  await assert.rejects(accounts.login('antigravity'), /先安装/)
  for (const invalid of ['other', 'constructor', ['codex'], 'codex login']) {
    await assert.rejects(accounts.login(invalid), /受支持/)
  }
  assert.deepEqual(
    calls.map(([id, args]) => [id, ...args]),
    [
      ['codex', 'login', 'status'],
      ['codex', 'login', 'status'],
    ],
  )
})

test('explicit OAuth starts the official CLI, then verifies its exit status before showing connected', async () => {
  const calls = []
  let complete = false
  const accounts = officialLogin(
    () => true,
    async (id, args) => {
      calls.push([id, ...args])
      return args.length === 1 || complete ? 0 : 1
    },
  )
  await assert.rejects(accounts.login('antigravity'), /未确认登录/)
  assert.deepEqual(calls, [
    ['antigravity', 'login', '--status'],
    ['antigravity', 'login'],
    ['antigravity', 'login', '--status'],
  ])
  const success = officialLogin(
    () => true,
    async (id, args) => {
      if (args.length === 1) complete = true
      return complete ? 0 : 1
    },
  )
  await success.login('codex')
  assert.equal((await success.list()).codex, 'connected')
})

test('renewing a connected account requires explicit confirmation and never logs out first', async () => {
  const calls = []
  const accounts = officialLogin(() => true, async (id, args) => {
    calls.push([id, ...args])
    return 0
  })
  await assert.rejects(accounts.login('codex', 'true'), /已检测/)
  await accounts.login('codex', true)
  assert.deepEqual(calls.map((call) => call.join(' ')), [
    'codex login status', 'codex login status', 'codex login', 'codex login status',
  ])
})
