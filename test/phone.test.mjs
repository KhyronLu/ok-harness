import test from 'node:test'
import assert from 'node:assert/strict'
import { request as https } from 'node:https'
import { request as http } from 'node:http'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { database, hash, uid } from '../server/store.mjs'
import { phones } from '../server/phone.mjs'
import { importHistory, rememberLocal } from '../server/projects.mjs'
import { historyFollower } from '../server/follow.mjs'
import { subscription } from '../server/phone-push.mjs'

async function scenario(t, relay = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'okh-scope-')))
  const s = database(join(root, 'state')),
    project = await rememberLocal(s, root)
  const uuid = uid()
  const source = 'antigravity'
  const record = {
    title: '本地任务',
    agent: source,
    native: { app: source, uuid },
    messages: [{ author: 'me', body: '任务起点' }],
    activity: { steps: [{ index: 1, type: 'note', text: '确认输入' }] },
  }
  const { id } = await importHistory(s, project, source, hash('agy:antigravity:' + uuid), async () => record)
  const engine = { project: () => project, activities: new Map(), partials: new Map() }
  let stamp = Date.now(),
    cookie = ''
  const calls = [],
    notifications = []
  const app = phones(
    s,
    resolve('dist'),
    engine,
    historyFollower(
      s,
      async () => structuredClone(record),
      () => stamp,
    ),
    {
      interfaces: () => [{ address: '127.0.0.1', mask: '255.255.255.255' }],
      port: 0,
      domain: 'test.example.org',
      control: async (input) => {
        calls.push(input)
        return input.command === 'stop' ? 'stopped' : 'sent'
      },
      now: () => stamp,
      sendPush: async (_, d, event) => notifications.push(event),
    },
  )
  t.after(() => {
    app.stop()
    s.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const admin = (action, extra = {}) => app.admin({ room: id, action, ...extra })
  const { server } = await admin('start', { address: relay ? 'relay' : '127.0.0.1' })
  const send = (op, body = {}, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = (relay ? http : https)(
        {
          agent: false,
          host: '127.0.0.1',
          port: app.port,
          rejectUnauthorized: false,
          method: 'POST',
          path: '/phone/api/' + op,
          headers: {
            'Content-Type': 'application/json',
            'X-OKH': '1',
            Origin: 'https://' + server.host,
            Host: server.host,
            Cookie: cookie,
            ...headers,
          },
        },
        (res) => {
          const raw = res.headers['set-cookie']?.[0]
          if (raw) {
            assert.match(raw, /^__Host-okhp=.*Secure; HttpOnly; Path=\/; SameSite=Strict/)
            cookie = raw.split(';')[0]
          }
          let data = ''
          res.on('data', (d) => (data += d))
          res.on('end', () => resolve({ status: res.statusCode, ...JSON.parse(data) }))
        },
      )
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  const pair = async (write = true) => {
    const token = (await admin('invite', { write })).url.split('#')[1]
    const answer = await send('pair', { token })
    assert.equal(answer.status, 200)
    assert.equal((await send('read', { id })).status, 401)
    await admin('approve', { code: answer.code })
    return token
  }
  return { s, admin, id, app, uuid, record, engine, calls, send, pair, notifications, advance: (ms) => (stamp += ms) }
}
test('QR expiry, one use, confirmation, origin, view-only scope, port isolation and revocation', async (t) => {
  const { admin, id, send, pair, advance } = await scenario(t)
  assert.equal((await send('list')).status, 401)
  const token = (await admin('invite')).url.split('#')[1]
  advance(301000)
  assert.equal((await send('pair', { token })).status, 401)
  const used = await pair(false)
  assert.equal((await send('pair', { token: used })).status, 401)
  assert.equal((await send('list', {}, { Origin: 'https://elsewhere.invalid' })).status, 403)
  assert.equal((await send('list', {}, { Host: 'localhost' })).status, 403)
  assert.equal((await send('read', { id: uid() })).status, 403)
  assert.equal((await send('send', { id, text: 'test', key: uid() })).status, 403)
  assert.equal((await send('notify', { sub: {} })).status, 403)
  assert.equal((await send('state', { id })).status, 403)
  assert.equal((await send('read', { id })).messages.length, 1)
  const { devices } = await admin('status')
  await admin('revoke', { device: devices[0].id })
  assert.equal((await send('list')).status, 401)
})
test('original Antigravity identity, deduplicated steer, stale turn rejection, actual stop target and branch separation', async (t) => {
  const { s, id, uuid, send, pair, calls, record, advance } = await scenario(t)
  await pair()
  const first = await send('read', { id })
  assert.equal(first.activity.steps[0].text, '确认输入')
  assert.ok(!JSON.stringify(first).includes(uuid))
  const steer = {
    id,
    token: first.token,
    key: uid(),
    text: '继续',
    uuid: uid(),
    agent: 'codex',
    access: 'danger-full-access',
  }
  assert.equal((await send('send', steer)).outcome, 'sent')
  assert.equal((await send('send', steer)).outcome, 'sent')
  assert.deepEqual(calls, [{ agent: 'antigravity', uuid, pending: true, command: 'send', text: '继续' }])
  assert.equal(s.read(id).length, 1)
  record.messages.push({ author: 'me', body: '继续' })
  advance(1600)
  assert.equal((await send('stop', { id, key: uid(), token: first.token })).status, 409)
  const current = await send('read', { id })
  const stop = { id, key: uid(), token: current.token }
  assert.equal((await send('stop', stop)).outcome, 'stopped')
  assert.equal((await send('stop', stop)).outcome, 'stopped')
  assert.equal((await send('read', { id })).status, 'stopped')
  assert.equal(calls.length, 2)
  s.post(s.room(id), 'me', '已经在本机续写')
  assert.equal((await send('read', { id })).status, 409)
  assert.equal((await send('send', { ...steer, key: uid() })).status, 409)
})
test('future HTTPS option uses loopback only, mock push after final answer is deduplicated and has no message data', async (t) => {
  const { id, record, advance, pair, notifications, app, send } = await scenario(t, true)
  await pair()
  const sub = {
    endpoint: 'https://web.push.apple.com/test',
    keys: { auth: 'a'.repeat(22), p256dh: 'B'.repeat(87) },
  }
  for (const endpoint of [
    'https://127.0.0.1/test',
    'https://web.push.apple.com.evil.invalid/a',
    'http://fcm.googleapis.com/',
  ])
    assert.throws(() => subscription({ ...sub, endpoint }))
  assert.equal((await send('notify', { sub })).status, 200)
  await app.tick()
  assert.equal(notifications.length, 0)
  record.messages.push({ author: 'antigravity', body: '完成', at: Date.now() })
  advance(10000)
  await app.tick()
  await app.tick()
  assert.equal(notifications.length, 1)
  assert.deepEqual(Object.keys(notifications[0]), ['room', 'seq'])
  assert.equal(notifications[0].room, id)
})
test('paired phones can follow team task progress and receive state revisions', async (t) => {
  const { s, id, engine, admin, send, pair } = await scenario(t)
  const r = s.room(id)
  r.kind = 'meeting'
  r.group = true
  r.members = ['codex', 'antigravity']
  r.phase = 'work'
  r.active = 'antigravity'
  r.queue = ['antigravity']
  r.turn = uid()
  r.work = {
    state: 'running',
    access: 'read-only',
    lead: 'codex',
    tasks: [
      { id: 'task-1', title: '读取项目', target: 'antigravity', state: 'running' },
      { id: 'task-2', title: '汇总结果', target: 'codex', state: 'queued' },
    ],
  }
  s.save(r)
  engine.roster = () => [
    { id: 'codex', name: 'Codex' },
    { id: 'antigravity', name: 'Antigravity' },
  ]
  await pair(false)
  const first = await send('read', { id })
  assert.equal(first.group, true)
  assert.equal(first.write, false)
  assert.deepEqual(first.memberNames, { codex: 'Codex', antigravity: 'Antigravity' })
  assert.equal(first.status, 'running')
  assert.deepEqual(first.team.tasks.map((task) => task.state), ['running', 'queued'])
  r.active = null
  r.queue = []
  r.phase = ''
  r.turn = uid()
  r.work.state = 'done'
  r.work.tasks[0].state = 'done'
  r.work.tasks[1].state = 'skipped'
  s.save(r)
  const next = await send('read', { id, rev: first.rev })
  assert.equal(next.unchanged, undefined)
  assert.equal(next.status, 'done')
  assert.deepEqual(next.team.tasks.map((task) => task.state), ['done', 'skipped'])
})

test('native CLI histories can be viewed on the phone without granting command access', async (t) => {
  const { s, id, pair, send, calls } = await scenario(t)
  const room = s.room(id)
  room.origin.client = 'cli'
  s.save(room)
  await pair(true)
  const state = await send('read', { id })
  assert.equal(state.messages.length, 1)
  assert.equal((await send('send', { id, key: uid(), token: state.token, text: 'test' })).status, 403)
  assert.deepEqual(calls, [])
})
