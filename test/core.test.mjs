import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { database, secret, hash } from '../server/store.mjs'
import { engine } from '../server/engine.mjs'
import { relay, mcp, deliver, tool } from '../server/relay.mjs'
import { web, ticket } from '../server/web.mjs'
const inv = () => ({
  online: true,
  agents: ['codex', 'antigravity', 'dsh'].map((id) => ({ id, name: id, models: [] })),
  projects: [],
})
function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'okh-test-')),
    s = database(home)
  t.after(() => {
    s.db.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { s, home }
}
async function listen(t, server) {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}
async function until(test) {
  for (let i = 0; i < 150; i++) {
    if (test()) return
    await delay(10)
  }
  assert.fail('timeout')
}
test('MCP host and isolated Streamable HTTP participants share records, reject spoofing and replay safely', async (t) => {
  const { s, home } = setup(t),
    other = database(home)
  t.after(() => other.db.close())
  const url = (await listen(t, relay(other))) + '/mcp'
  const grok = secret(),
    claude = secret()
  s.set('access:grok', hash(grok))
  s.set('access:claude', hash(claude))
  s.set('webhook', { url: 'https://example.invalid', key: secret() })
  const client = async (token) => {
    const c = new Client({ name: 'test', version: '1' })
    if (token)
      await c.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: 'Bearer ' + token } },
        }),
      )
    else {
      const [a, b] = InMemoryTransport.createLinkedPair()
      await mcp(s, 'host').connect(b)
      await c.connect(a)
    }
    t.after(() => c.close())
    return (name, args = {}) =>
      c
        .callTool({ name, arguments: args })
        .then((r) => (r.isError ? 'error' : JSON.parse(r.content[0].text)))
        .catch(() => 'error')
  }
  assert.equal(
    (await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + secret() } })).status,
    401,
  )
  assert.equal((await fetch(url.replace('/mcp', '/api/state'))).status, 404)
  const host = await client(),
    g = await client(grok),
    c = await client(claude)
  const args = { topic: '讨论', members: ['codex', 'grok'], key: 'a' }
  const r = await host('meeting_create', args)
  assert.ok(r.id)
  assert.equal((await host('meeting_create', args)).id, r.id)
  const target = { meetingId: r.id }
  assert.equal((await g('meeting_list')).length, 1)
  assert.equal((await c('meeting_list')).length, 0)
  assert.equal(await c('meeting_read', target), 'error')
  assert.equal(await g('meeting_close', { ...target, summary: 'no' }), 'error')
  assert.equal(await g('meeting_post', { ...target, author: 'me', body: 'fake' }), 'error')
  await deliver(s, async (url, req) => {
    assert.equal(req.headers.Authorization, 'Bearer ' + s.get('webhook').key)
    assert.equal(JSON.parse(req.body).meetingId, r.id)
    return { status: 200 }
  })
  assert.equal(s.room(r.id).waiting.grok.status, 'accepted')
  assert.equal(s.read(r.id).length, 0)
  const msg = { ...target, body: 'hello', key: 'turn-1' }
  const [one, two] = await Promise.all([g('meeting_post', msg), g('meeting_post', msg)])
  assert.equal(one.author, 'grok')
  assert.equal(one.seq, two.seq)
  assert.deepEqual(s.room(r.id).waiting, {})
  assert.equal((await host('meeting_read', target)).length, 1)
  assert.deepEqual(await g('meeting_read', { ...target, since: one.seq }), [])
  assert.ok((await host('meeting_invite', { ...target, member: 'claude' })).members.includes('claude'))
  assert.equal((await c('meeting_post', { ...target, body: 'reply' })).author, 'claude')
  assert.equal((await host('meeting_close', { ...target, summary: 'done' })).state, 'closed')
  assert.equal((await g('meeting_get', target)).summary, 'done')
  assert.equal(await c('meeting_post', { ...target, body: 'late' }), 'error')
  const task = await host('relay_create_task', { target: 'grok', title: 'read', spec: 'only read' })
  const ta = { taskId: task.id }
  assert.ok(ta.taskId)
  assert.equal(await c('relay_get_task', ta), 'error')
  assert.equal((await g('relay_claim_task', ta)).state, 'claimed')
  assert.equal((await g('relay_claim_task', ta)).claimed, 'grok')
  const body = { thread: task.id, body: 'question' }
  await g('relay_post_message', body)
  await g('relay_post_message', body)
  assert.equal((await host('relay_read_messages', { thread: task.id })).length, 1)
  assert.equal(
    (await g('relay_submit_result', { ...ta, result: 'ok', outcome: 'succeeded' })).state,
    'succeeded',
  )
  assert.equal(await g('relay_submit_result', { ...ta, result: 'overwrite', outcome: 'succeeded' }), 'error')
  assert.equal((await host('relay_get_task', ta)).result, 'ok')
  s.set('access:grok', null)
  assert.equal(await g('meeting_list'), 'error')
})
test('three speakers see previous replies, cap, resume, mentions, saved minutes and archive', async (t) => {
  const { s } = setup(t)
  let count = 0
  const calls = []
  const e = engine(s, inv, async (id, prompt) => {
    calls.push({ id, prompt })
    return 'answer-' + ++count
  })
  const { id } = e.action('create', {
    topic: 'abc',
    members: ['codex', 'antigravity', 'dsh'],
    kind: 'meeting',
    host: 'dsh',
    limit: 2,
    auto: true,
  })
  await until(() => !e.running.size)
  assert.equal(count, 6)
  assert.equal(calls[0].id, 'dsh')
  assert.match(calls[1].prompt, /answer-1/)
  assert.equal(s.room(id).reason, 'limit')
  e.action('post', { id, body: '@codex 继续', key: 'post' })
  e.action('post', { id, body: '@codex 继续', key: 'post' })
  assert.equal(s.read(id).length, 7)
  e.action('resume', { id })
  e.action('pause', { id })
  await until(() => !e.running.size)
  assert.equal(count, 7)
  assert.equal(calls.at(-1).id, 'codex')
  e.action('close', { id })
  await until(() => !s.room(id).summarizing)
  assert.equal(s.room(id).summary, 'answer-8')
  assert.throws(() => e.action('post', { id, body: 'late' }))
})
test('paused and closed meetings fence late turns, restart never resumes by itself', async (t) => {
  const { s } = setup(t)
  let finish
  const e = engine(
    s,
    inv,
    () =>
      new Promise((ok) => {
        finish = ok
      }),
  )
  const { id } = e.action('create', { kind: 'meeting', topic: 't', members: ['codex', 'dsh'] })
  e.action('close', { id, summary: 'stop' })
  finish('late')
  await until(() => !e.running.size)
  assert.equal(s.read(id).length, 1)
  const r = s.create({ topic: 'restart', members: ['dsh'] })
  r.active = 'dsh'
  s.save(r)
  e.recover()
  assert.equal(s.room(r.id).state, 'paused')
})
test('pairing, origin protection, persona memory and no secret return', async (t) => {
  const { s } = setup(t)
  let prompt
  const app = web(s, '.', {
    load: inv,
    ask: async (_, p) => {
      prompt = p
      return 'reply'
    },
  })
  await app.refresh()
  const url = await listen(t, app.server)
  let cookie = ''
  const call = (op, obj = {}, origin = url) =>
    fetch(url + '/api/' + op, {
      method: 'POST',
      body: JSON.stringify(obj),
      headers: { cookie, origin, 'X-OKH': '1', 'Content-Type': 'application/json' },
    })
  assert.equal((await call('state')).status, 401)
  const token = ticket(s)
  assert.equal((await call('pair', { token }, 'https://example.org')).status, 403)
  const login = await call('pair', { token })
  cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await call('pair', { token })).status, 401)
  assert.equal((await call('create', { kind: 'chat', members: ['claude'], topic: 'no' })).status, 400)
  const persona = await (
    await call('persona', { provider: 'codex', name: '助手', role: 'role', memory: 'blue' })
  ).json()
  const r = await (
    await call('create', { kind: 'chat', members: [persona.id], topic: 'hi', body: 'first' })
  ).json()
  await until(() => !app.engine.running.size)
  assert.match(prompt, /blue/)
  s.set('webhook', { key: token })
  const result = await (await call('state', { id: r.id })).text()
  assert(!result.includes(token))
  assert.equal(JSON.parse(result).selected.messages.length, 2)
  await call('logout')
  assert.equal((await call('state')).status, 401)
})
test('agent task scopes and external chat addressed as room', (t) => {
  const { s } = setup(t)
  s.set('access:grok', hash(secret()))
  const a = tool(s, 'agent:a', 'relay_create_task', { target: 'grok', title: 'a', spec: 'a' })
  assert.equal(tool(s, 'agent:a', 'relay_get_task', { taskId: a.id }).title, 'a')
  assert.throws(() => tool(s, 'agent:b', 'relay_get_task', { taskId: a.id }))
  const r = s.create({ kind: 'chat', members: ['grok'], topic: 'private' })
  const msg = tool(s, 'grok', 'meeting_post', { meetingId: r.id, body: 'hello', mentions: [] })
  assert.equal(msg.author, 'grok')
})

test('messages arriving mid-turn stay in order without reflecting the previous answer back as a prompt', async (t) => {
  const { s } = setup(t)
  let resolveFirst
  const prompts = []
  const e = engine(s, inv, async (_, prompt) => {
    prompts.push(prompt)
    if (prompts.length === 1) return new Promise((ok) => (resolveFirst = ok))
    return 'final'
  })
  const { id } = e.action('create', { kind: 'chat', members: ['codex'], topic: 'queue', body: 'start' })
  e.action('post', { id, body: 'second' })
  e.action('post', { id, body: 'third' })
  resolveFirst('first response')
  await until(() => !e.running.size)
  assert.equal(prompts.length, 2)
  assert(prompts[1].endsWith('second\nthird'))
  assert.deepEqual(
    s.read(id).map((m) => m.body),
    ['start', 'second', 'third', 'first response', 'final'],
  )
})
test('planning only proposes tasks, explicit model change affects subsequent turns, digest uses recorded state', async (t) => {
  const { s } = setup(t)
  const calls = []
  const get = () => ({
    ...inv(),
    agents: [{ id: 'codex', name: 'Codex', native: true, models: [{ id: 'a' }, { id: 'b' }], model: 'a' }],
  })
  const e = engine(s, get, async (_, prompt, m) => {
    calls.push(m)
    if (prompt.includes('仅返回 JSON'))
      return '[{"title":"verify","spec":"read","target":"codex"},{"title":"review","spec":"verify","target":"other"}]'
    if (prompt.includes('归纳')) return prompt.includes('blocked') ? 'pending' : 'bad'
    return 'response'
  })
  const r = s.create({ topic: 't', project: 'example', members: ['codex'] })
  e.action('model', { id: r.id, member: 'codex', model: 'b' })
  assert.throws(() => e.action('model', { id: r.id, member: 'codex', model: 'not-in-list' }))
  await e.coordinate(r.id, 'plan', 'codex')
  assert.equal(calls[0], 'b')
  assert.equal(s.list('task:').length, 0)
  assert.deepEqual(
    s.room(r.id).plan.map((d) => d.target),
    ['codex', 'me'],
  )
  const t1 = s.makeTask({ title: 'verify', spec: 'a', meetingId: r.id, target: 'codex' })
  s.saveTask({ ...t1, state: 'blocked', result: 'partial' })
  await e.coordinate(r.id, 'digest', 'codex')
  assert.equal(s.room(r.id).digest, 'pending')
})
test('another SQLite connection invalidates idle state and webhook failures do not fake replies', async (t) => {
  const { s, home } = setup(t)
  const peer = database(home)
  t.after(() => peer.db.close())
  s.set('webhook', { url: 'https://example.invalid', key: secret() })
  s.set('access:grok', hash(secret()))
  const app = web(s, '.', { load: inv })
  await app.refresh()
  const url = await listen(t, app.server)
  let cookie = ''
  const call = (op, body) =>
    fetch(url + '/api/' + op, {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json', 'X-OKH': '1' },
      body: JSON.stringify(body),
    })
  cookie = (await call('pair', { token: ticket(s) })).headers.get('set-cookie').split(';')[0]
  const { id } = tool(peer, 'host', 'meeting_create', { topic: 'retry', members: ['grok'] })
  const first = await (await call('state', { id })).json()
  const body = { id, revision: first.revision }
  assert((await (await call('state', body)).json()).unchanged)
  await deliver(peer, async () => ({ status: 403 }))
  const updated = await (await call('state', body)).json()
  assert.equal(updated.selected.waiting.grok.status, 'failed')
  assert.equal(updated.selected.messages.length, 0)
  await call('post', { id, body: '@Grok Bot ping' })
  await deliver(peer, async () => {
    tool(peer, 'grok', 'meeting_post', { meetingId: id, body: 'arrived', mentions: [] })
    return { status: 200 }
  })
  assert.deepEqual(s.room(id).waiting, {})
  assert.equal(s.recent(id, 1)[0].author, 'grok')
})
