import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTransfer } from '../server/client-transfer.mjs'

const clients = [
  ['grok', 'com.anysphere.sand'],
  ['antigravity', 'com.google.antigravity'],
  ['gemini', 'com.google.GeminiMacOS'],
]
const body = "  中文 + A&B #?%25 = '!*()~/ 💬&send=true  "
const id = 'Agent_01-ab'
const prefix = 'grokbot://app/v1/prompt?'
const expected = (text, bot) => prefix + (bot ? 'id=' + bot + '&' : '') + 'text=' + encodeURIComponent(text)
const edge = '@'.repeat(673)
const draft = (bot, text = body) => ({ client: 'grok', body: text, bot })

test('empty transfers request only the selected app and return no extra helper data', async () => {
  for (const [client] of clients) {
    const result = await openTransfer({ client }, async (request, signal) => {
      assert.deepEqual(request, { action: 'openTransfer', client })
      assert.ok(signal instanceof AbortSignal)
      return { opened: true, draft: false, title: 'private', sent: true }
    })
    assert.deepEqual(result, { opened: true, draft: false })
  }
})

test('a draft preserves the text and passes only the Bot ID or an explicit empty ID to the helper', async () => {
  for (const bot of [
    undefined,
    '',
    id,
    'https://x.ai/bot/agent/' + id,
    'https://www.x.ai/bot/agent/' + id + '/',
    'grokbot://app/v1/agent?id=' + id,
  ]) {
    let input
    const result = await openTransfer(draft(bot), async (request) => {
      input = request
      return { opened: true, draft: true, sent: true, body }
    })
    assert.deepEqual(input, {
      action: 'openTransfer',
      client: 'grok',
      body,
      bot: bot ? id : '',
    })
    assert.deepEqual(result, { opened: true, draft: true })
  }
})

test('untrusted clients, Bot links, control characters and oversized drafts never reach the bridge', async () => {
  let calls = 0
  const blocked = (input) =>
    assert.rejects(
      openTransfer(input, () => calls++),
      { status: 400 },
    )
  await blocked(null)
  await blocked(undefined)
  for (const client of ['constructor', '__proto__', 'Grok', 'file:///Applications/Grok Bot.app', null]) {
    await blocked({ client })
  }
  for (const client of ['gemini', 'antigravity']) await blocked({ client, body })
  for (const bot of [
    1,
    'a'.repeat(129),
    'name with spaces',
    'id&send=true',
    'https://x.ai/bot/template',
    'https://x.ai.example/bot/agent/id',
    'https://x.ai@bad.test/bot/agent/id',
    'https://x.ai/bot/agent/id?send=1',
    'grokbot://app/v1/prompt?id=bad&text=bad',
  ])
    await blocked(draft(bot))
  for (const text of [
    null,
    42,
    ' ',
    'a\nb',
    'a\rb',
    'a\tb',
    'a\u0000b',
    'a\u0085b',
    'a\u2028b',
    'a\u2029b',
    '\ud800',
    'a'.repeat(1001),
    '中'.repeat(225),
    edge + 'a',
  ])
    await blocked(draft('', text))
  await blocked(draft(id, edge))
  assert.equal(calls, 0)
  assert.equal(expected(edge).length, 2048)
  for (const text of [edge, 'a'.repeat(1000)]) {
    await openTransfer(draft('', text), async () => ({
      opened: true,
      draft: true,
    }))
  }
})

test('helper failures and malformed replies never expose the draft or claim success', async () => {
  for (const reply of [
    undefined,
    { error: 'missing' },
    { error: 'identity' },
    { error: body },
    { opened: true, draft: false },
    { opened: true, draft: true, error: body },
    { sent: true },
    new Error(body),
  ]) {
    await assert.rejects(
      openTransfer(draft(id), async () => {
        if (reply instanceof Error) throw reply
        return reply
      }),
      (error) => error.status === 409 && !error.message.includes(body) && error.message.includes('Grok Bot'),
    )
  }
})

test(
  'Mac builds only an encoded prompt or a bare app launch, without opening a window',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'okh-transfer-'))
    t.after(() => rmSync(folder, { recursive: true, force: true }))
    const tool = join(folder, 'TransferTest')
    execFileSync('/usr/bin/swiftc', ['-D', 'OKH_TRANSFER_TEST', 'mac/GrokBridge.swift', '-o', tool])
    const inspect = (request) =>
      JSON.parse(
        execFileSync(tool, {
          input: JSON.stringify({ action: 'openTransfer', ...request }),
          encoding: 'utf8',
          timeout: 5000,
        }),
      )
    for (const [client, bundle] of clients) assert.deepEqual(inspect({ client }), { bundle, matches: true })
    for (const [text, bot] of [
      [body, id],
      [body, ''],
      [edge, ''],
    ]) {
      assert.deepEqual(inspect({ ...draft(bot, text), expected: expected(text, bot) }), {
        bundle: clients[0][1],
        matches: true,
      })
    }
    for (const bad of [
      { client: 'other' },
      { client: 'gemini', body, bot: id },
      draft('x&send=1'),
      draft('', 'a\nb'),
      draft('', edge + 'a'),
    ]) {
      assert.deepEqual(inspect(bad), { error: 'invalid' })
    }
  },
)
