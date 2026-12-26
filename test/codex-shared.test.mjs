import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { connectCodex, sharedCodex } from '../server/codex-shared.mjs'
import { approvals } from '../server/codex-approvals.mjs'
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
  'thread/start': { thread, cwd, sandbox: { type: 'readOnly' }, approvalPolicy: 'on-request' },
  'thread/resume': { thread, cwd, sandbox: { type: 'workspaceWrite' }, approvalPolicy: 'on-request' },
  'thread/turns/list': { data: [{ id: native.turn, status: 'completed' }] },
  'turn/start': { turn: { id: turnId, status: 'inProgress' } },
  'turn/interrupt': {},
  'turn/steer': { turnId },
}

function fixture(replace = {}) {
  const calls = [],
    replies = []
  const client = {
    reply(id, result) {
      replies.push({ id, result })
    },
    async call(method, params) {
      calls.push({ method, params })
      return replace[method] || answers[method]
    },
    close() {
      client.onClose?.()
    },
  }
  const service = sharedCodex(async () => client)
  return { client, calls, service, replies }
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
  assert(!('sandboxPolicy' in calls[3].params))
  assert(!('approvalPolicy' in calls[3].params))
  assert.equal(result.turnId, turnId)
  assert(service.owns(threadId))
  assert(service.canInterrupt(threadId, turnId, cwd))
  assert(!service.canInterrupt(threadId, native.turn, cwd))
  assert(!service.canInterrupt(threadId, turnId, '/other'))
  assert(!service.canInterrupt(uid(), turnId, cwd))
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
  const running = { ...input, choice: undefined, native: { ...native, turn: turnId } }
  await assert.rejects(service.submit({ ...running, phone: true }), /仍在运行/)
  await assert.rejects(service.submit({ ...running, cwd: '/elsewhere' }), /仍在运行/)
  assert.equal((await service.submit({ ...running, text: 'and this' })).outcome, 'steered')
  assert.deepEqual(calls.at(-1), {
    method: 'turn/steer',
    params: { threadId, expectedTurnId: turnId, input: [{ type: 'text', text: 'and this', text_elements: [] }] },
  })
  await service.submit({ ...input, command: 'stop', native: { ...native, turn: turnId } })
  assert.deepEqual(calls.at(-1), { method: 'turn/interrupt', params: { threadId, turnId } })
  client.onEvent('turn/completed', { threadId, turn: { id: turnId } })
  assert(!service.owns(threadId))
  assert(!service.canInterrupt(threadId, turnId, cwd))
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
  for (const { params } of calls) {
    for (const key of ['sandbox', 'sandboxPolicy', 'approvalPolicy', 'approvalsReviewer', 'permissions'])
      assert(!Object.hasOwn(params, key))
  }
  assert.equal(service.status(threadId, cwd).sandbox, 'readOnly')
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

test('Mac respects effective desktop sandbox and reviewer, including custom profiles, or fails closed', async () => {
  for (const [type, approvalPolicy] of [
    ['readOnly', 'on-request'],
    ['workspaceWrite', 'untrusted'],
    ['dangerFullAccess', 'never'],
    ['externalSandbox', { granular: { sandbox_approval: true } }],
  ]) {
    const { service, client, calls } = fixture({
      'thread/resume': { thread, cwd, sandbox: { type }, approvalPolicy, approvalsReviewer: 'user' },
    })
    await service.submit(input)
    const access = service.status(threadId, cwd)
    assert.equal(access.sandbox, type)
    assert.equal(access.policy, typeof approvalPolicy === 'string' ? approvalPolicy : 'granular')
    assert.equal(access.reviewer, 'user')
    assert.deepEqual(calls[1].params, { threadId, excludeTurns: true })
    assert.deepEqual(calls.at(-1).params, {
      threadId,
      input: [{ type: 'text', text: input.text, text_elements: [] }],
      ...choice,
    })
    client.close()
    assert.equal(service.status(threadId, cwd), undefined)
  }
  for (const bad of [{ approvalPolicy: undefined }, { sandbox: null }, { approvalPolicy: 'unknown' }]) {
    const { service, calls } = fixture({ 'thread/resume': { ...answers['thread/resume'], ...bad } })
    await assert.rejects(service.submit(input), /无法确认 Codex 当前权限/)
    assert(!calls.some((c) => c.method === 'turn/start'))
  }
})

test('mobile requests keep read-only and cannot surface or grant desktop approvals', async () => {
  const { service, calls, client } = fixture()
  await service.submit({ ...input, phone: true })
  assert.deepEqual(calls.at(-1).params.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.equal(calls.at(-1).params.approvalPolicy, 'never')
  assert.equal(client.onRequest, undefined)
  assert.equal(service.status(threadId, cwd), undefined)
  assert.throws(() => service.decide(threadId, cwd, { allow: true }), /没有待处理/)
  assert(service.canInterrupt(threadId, turnId, cwd))
  client.closed = true
  assert(!service.canInterrupt(threadId, turnId, cwd))
  await assert.rejects(service.submit({ ...input, command: 'stop', native: { ...native, turn: turnId } }), /只能停止/)
  client.close()
})

const commandRequest = 'item/commandExecution/requestApproval'
const fileRequest = 'item/fileChange/requestApproval'
const elicitation = 'mcpServer/elicitation/request'
const request = (id, method, extra = {}) => ({
  id,
  method,
  params: { threadId, turnId, itemId: 'i', ...extra },
})
const file = {
  id: 'i',
  type: 'fileChange',
  changes: [{ path: 'amount.js', kind: { type: 'update' }, diff: '-2\n+37' }],
}

test('file approval ahead of turn ACK uses the matching diff, once, in this project and turn only', async () => {
  const { service, client, replies } = fixture()
  const call = client.call
  client.call = async (method, params) => {
    if (method === 'turn/start') {
      client.onEvent('item/started', { threadId, turnId, item: file })
      client.onRequest(request(0, fileRequest))
    }
    return call(method, params)
  }
  await service.submit(input)
  const { key, files } = service.status(threadId, cwd).approval
  assert.equal(files[0].diff, file.changes[0].diff)
  assert.equal(files[0].path, file.changes[0].path)
  const decision = { turn: turnId, key, allow: true }
  assert(service.pending(threadId))
  assert.equal(service.status(threadId, 'another'), undefined)
  assert.throws(() => service.decide(uid(), cwd, decision))
  assert.throws(() => service.decide(threadId, 'another', decision))
  for (const bad of [{ key: uid() }, { turn: uid() }, { allow: 1 }]) {
    assert.throws(() => service.decide(threadId, cwd, { ...decision, ...bad }))
  }
  assert.deepEqual(replies, [])
  service.decide(threadId, cwd, decision)
  assert.throws(() => service.decide(threadId, cwd, decision))
  assert.deepEqual(replies, [{ id: 0, result: { decision: 'accept' } }])
  assert(!service.pending(threadId))
  client.close()
})

test('approval queue invalidates stale events, resolves externally and never accepts unknown requests', async () => {
  const { service, client, replies } = fixture()
  await service.submit(input)
  const ask = (id, extra = {}) => client.onRequest(request(id, commandRequest, { command: 'pwd', ...extra }))
  ask('a', { threadId: uid() })
  ask('b', { turnId: uid() })
  ask('c', { availableDecisions: ['acceptForSession', 'cancel'] })
  client.onRequest(request('d', fileRequest))
  client.onRequest(request('e', 'unsupported'))
  assert.equal(replies.length, 5)
  assert(replies.every((r) => r.result === undefined))
  assert(!service.pending(threadId))
  ask(1)
  ask(2, { itemId: 'other' })
  const key = service.status(threadId, cwd).approval.key
  client.onEvent('serverRequest/resolved', { threadId: uid(), requestId: 1 })
  assert.equal(service.status(threadId, cwd).approval.key, key)
  client.onEvent('serverRequest/resolved', { threadId, requestId: 1 })
  assert.notEqual(service.status(threadId, cwd).approval.key, key)
  assert.throws(() => service.decide(threadId, cwd, { turn: turnId, key, allow: true }))
  client.onEvent('item/completed', { threadId, turnId, item: { id: 'other' } })
  assert(!service.pending(threadId))
  assert.equal(replies.length, 5)
  ask(3)
  ask(3)
  assert(!service.pending(threadId))
  ask(4)
  client.close()
  assert(!service.pending(threadId))
  assert(!service.owns(threadId))
})

test('command, network and permission decisions are restricted to the displayed scope', async () => {
  const { service, client, replies } = fixture()
  await service.submit(input)
  const decision = (allow) =>
    service.decide(threadId, cwd, {
      key: service.status(threadId, cwd).approval.key,
      turn: turnId,
      allow,
      scope: 'session',
      permissions: { other: true },
    })
  client.onRequest(request(1, commandRequest, { command: 'pwd', availableDecisions: ['accept', 'cancel'] }))
  decision(false)
  client.onRequest(
    request(2, commandRequest, { command: 'example', networkApprovalContext: { host: 'local.test' } }),
  )
  const detail = service.status(threadId, cwd).approval.detail
  assert.match(detail, /local.test/)
  assert.match(detail, /example/)
  decision(true)
  const permissions = { fileSystem: { write: ['somewhere'] } }
  for (const id of [3, 4]) {
    client.onRequest(request(id, 'item/permissions/requestApproval', { permissions }))
    decision(id === 4)
  }
  assert.deepEqual(
    replies.map((r) => r.result),
    [
      { decision: 'cancel' },
      { decision: 'accept' },
      { permissions: {}, scope: 'turn' },
      { permissions, scope: 'turn' },
    ],
  )
  client.close()
})

test('Computer Use shows activity and requires explicit consent, validating the actual form options', async () => {
  const { service, client, replies } = fixture()
  await service.submit(input)
  const prompt = () => service.status(threadId, cwd).approval
  const item = { type: 'mcpToolCall', id: 'i', server: 'cua_repl', tool: 'js', arguments: { private: true } }
  client.onEvent('item/started', { threadId, turnId, item })
  assert.equal(service.status(threadId, cwd).computer, 'running')
  const form = {
    mode: 'form',
    serverName: 'cua_repl',
    message: 'Allow Calculator?',
    requestedSchema: { type: 'object', properties: {} },
  }
  for (const extra of [
    { mode: 'url' },
    { serverName: 'other' },
    { requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } },
  ]) {
    client.onRequest(request(uid(), elicitation, { ...form, ...extra }))
    assert(!prompt())
  }
  client.onRequest(request(0, elicitation, form))
  assert.equal(prompt().reason, form.message)
  assert(!JSON.stringify(prompt()).includes('private'))
  assert.equal(replies.length, 3)
  const decide = (allow, values) =>
    service.decide(threadId, cwd, { key: prompt().key, turn: turnId, allow, values })
  decide(true)
  client.onRequest(request(1, elicitation, form))
  decide(false)
  client.onRequest(
    request(2, elicitation, {
      ...form,
      requestedSchema: { type: 'object', properties: { access: { type: 'string', enum: ['once', 'deny'] } } },
    }),
  )
  assert.throws(() => decide(true, { access: 'session' }))
  decide(true, { access: 'once', other: true })
  assert.deepEqual(
    replies.slice(-3).map((r) => r.result),
    [
      { action: 'accept', content: {} },
      { action: 'decline', content: null },
      { action: 'accept', content: { access: 'once' } },
    ],
  )
  client.onEvent('item/completed', { threadId, turnId, item: { ...item, status: 'completed' } })
  assert.equal(service.status(threadId, cwd).computer, 'completed')
  client.close()
})

test('expiration declines an unanswered approval and discards its handle', async () => {
  const { client, replies } = fixture()
  const pending = approvals(client, threadId, turnId, cwd, () => {}, 10)
  pending.request(request(1, commandRequest, { command: 'pwd' }))
  const key = pending.current().key
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(pending.current(), undefined)
  assert.throws(() => pending.decide({ turn: turnId, key, allow: true }))
  assert.deepEqual(replies, [{ id: 1, result: { decision: 'decline' } }])
})

test('the listener hears each new approval once and how the turn ended', async () => {
  const { service, client } = fixture()
  const seen = []
  service.listen((id, kind) => seen.push([id, kind]))
  await service.submit(input)
  const ask = (id, itemId) => client.onRequest(request(id, commandRequest, { command: 'pwd', itemId }))
  ask(1, 'a')
  ask(2, 'b')
  assert.deepEqual(seen, [[threadId, 'approval']])
  // Answering the first one brings the second to the front.
  service.decide(threadId, cwd, { turn: turnId, key: service.status(threadId, cwd).approval.key, allow: false })
  assert.equal(seen.length, 2)
  client.onEvent('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
  assert.deepEqual(seen.at(-1), [threadId, 'done'])
  // The user stopped this one, so there is nothing to announce.
  await service.submit(input)
  client.onEvent('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
  assert.equal(seen.length, 3)
})

test('a desktop turn that may write is wrapped in snapshots, a read-only or phone turn is not', async () => {
  const log = []
  const track = (service) =>
    service.track({
      begin: async (at) => (log.push('begin ' + (at === cwd)), { id: 1 }),
      finish: async (mark, scope) => log.push('finish ' + scope),
      cancel: () => log.push('cancel'),
    })
  let f = fixture()
  track(f.service)
  await f.service.submit(input)
  assert.deepEqual(log, ['begin true'])
  f.client.onEvent('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
  assert.deepEqual(log.splice(0), ['begin true', 'finish codex:' + threadId])
  // The connection broke while Codex may still be writing: nothing to offer.
  f = fixture()
  track(f.service)
  await f.service.submit(input)
  f.client.close()
  assert.deepEqual(log.splice(0), ['begin true', 'cancel'])
  f = fixture()
  track(f.service)
  await f.service.submit({ ...input, phone: true })
  assert.deepEqual(log.splice(0), [])
  f = fixture({ 'turn/start': {} })
  track(f.service)
  await assert.rejects(f.service.submit(input))
  assert.deepEqual(log, ['begin true', 'cancel'])
})
