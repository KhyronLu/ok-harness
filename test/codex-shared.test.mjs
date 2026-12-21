import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { connectCodex, sharedCodex } from '../server/codex-shared.mjs'
import { uid } from '../server/store.mjs'

const threadId = uid(),
  cwd = tmpdir(),
  turnId = uid()
const choice = { model: 'gpt-test', effort: 'high' }
const native = { turn: uid(), client: 'vscode' }
const input = { threadId, cwd, text: 'hello', choice, native }
const thread = { id: threadId, source: 'vscode', cwd, status: { type: 'idle' } }
const answers = {
  'model/list': { data: [{ id: choice.model, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] },
  'thread/start': { thread, cwd },
  'thread/resume': { thread, cwd },
  'thread/turns/list': { data: [{ id: native.turn, status: 'completed' }] },
  'turn/start': { turn: { id: turnId, status: 'inProgress' } },
  'turn/interrupt': {},
}

function fixture(replace = {}) {
  const calls = []
  const client = {
    async call(method, params) {
      calls.push({ method, params })
      return replace[method] || answers[method]
    },
    close() {
      client.onClose?.()
    },
  }
  const service = sharedCodex(async () => client)
  return { client, calls, service }
}

test('existing connection resumes by id, checks the last turn and applies model and effort only to the new turn', async () => {
  const { service, calls, client } = fixture()
  const result = await service.submit(input)
  assert.deepEqual(
    calls.map((x) => x.method),
    ['model/list', 'thread/resume', 'thread/turns/list', 'turn/start'],
  )
  assert.deepEqual(calls[1].params, { threadId, excludeTurns: true })
  assert.equal(calls[3].params.threadId, threadId)
  assert.equal(calls[3].params.model, choice.model)
  assert.equal(calls[3].params.effort, choice.effort)
  assert.equal(calls[3].params.sandboxPolicy.type, 'readOnly')
  assert.equal(result.turnId, turnId)
  assert(service.owns(threadId))
  const p = { threadId, turnId, itemId: 'visible' }
  client.onEvent('item/started', { ...p, item: { type: 'agentMessage', id: p.itemId } })
  for (const extra of [{ threadId: uid() }, { turnId: uid() }, { itemId: 'other' }])
    client.onEvent('item/agentMessage/delta', { ...p, ...extra, delta: 'private' })
  client.onEvent('item/reasoning/textDelta', { ...p, delta: 'private' })
  client.onEvent('item/agentMessage/delta', { ...p, delta: 'visible' })
  assert.equal(service.preview(threadId, turnId), 'visible')
  assert.equal(service.preview(threadId, uid()), undefined)
  await assert.rejects(service.submit(input), /仍在运行/)
  await assert.rejects(service.submit({ ...input, command: 'stop' }), /只能停止/)
  await service.submit({ ...input, command: 'stop', native: { ...native, turn: turnId } })
  assert.deepEqual(calls.at(-1), { method: 'turn/interrupt', params: { threadId, turnId } })
  client.onEvent('turn/completed', { threadId, turn: { id: turnId } })
  assert(!service.owns(threadId))
})

test('new threads bind the server-assigned id before submitting any text', async () => {
  const { service, calls, client } = fixture()
  let created
  await service.submit({
    cwd,
    text: 'hello',
    choice,
    onCreated(id) {
      created = id
      assert.equal(calls.at(-1).method, 'thread/start')
      assert.equal(calls.at(-1).params.ephemeral, false)
    },
  })
  assert.equal(created, threadId)
  assert.equal(calls.at(-1).params.threadId, created)
  client.close()
})

test('foreign thread, changed history, pending turn and stale choice fail before sending', async () => {
  for (const override of [
    ...[
      { id: uid() },
      { source: 'cli' },
      { parentThreadId: uid() },
      { ephemeral: true },
      { cwd: 'elsewhere' },
      { status: { type: 'active' } },
    ].map((change) => ({ 'thread/resume': { thread: { ...thread, ...change }, cwd } })),
    { 'thread/turns/list': { data: [{ id: uid(), status: 'completed' }] } },
    { 'thread/turns/list': { data: [{ id: native.turn, status: 'inProgress' }] } },
    { 'model/list': { data: [] } },
  ]) {
    const { service, calls } = fixture(override)
    await assert.rejects(service.submit(input))
    assert(!calls.some((c) => c.method === 'turn/start'))
  }
  const { service, calls } = fixture()
  await assert.rejects(service.submit({ ...input, native: { ...native, running: true } }), /其他客户端/)
  assert.equal(calls.length, 0)
  await assert.rejects(
    sharedCodex(async () => {
      throw Error('missing')
    }).submit(input),
    /无法连接/,
  )
})

// Exercise real Unix socket framing and shutdown without starting an agent.
for (const scenario of ['occupied', 'lostAck', 'wrongHome'])
  test('local socket: ' + scenario, { skip: process.platform === 'win32' }, async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'okh-ws-'))
    const path = join(home, 'c')
    const server = createServer()
    const wss = new WebSocketServer({ server })
    const calls = []
    t.after(() => {
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      server.close()
      rmSync(home, { recursive: true, force: true })
    })
    wss.on('connection', (ws) =>
      ws.on('message', (raw) => {
        const { id, method } = JSON.parse(raw)
        calls.push(method)
        if (method === 'initialized') return
        if (method === 'turn/start') return ws.terminate()
        const error =
          method === 'thread/resume' && scenario === 'occupied'
            ? { code: -32600, message: 'thread ' + threadId + ' already has an active writer' }
            : undefined
        const result =
          method === 'initialize'
            ? { codexHome: scenario === 'wrongHome' ? tmpdir() : home }
            : answers[method]
        ws.send(JSON.stringify(error ? { id, error } : { id, result }))
      }),
    )
    server.listen(path)
    await once(server, 'listening')
    const service = sharedCodex(() => connectCodex(path, home))
    await assert.rejects(
      service.submit(input),
      { occupied: /其他客户端/, lostAck: /未自动重发/, wrongHome: /无法连接/ }[scenario],
    )
    assert.equal(calls.filter((x) => x === 'turn/start').length, scenario === 'lostAck' ? 1 : 0)
    assert.equal(calls.filter((x) => x === 'initialize').length, 1)
  })
