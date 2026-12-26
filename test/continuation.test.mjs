import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { database, hash, uid } from '../server/store.mjs'
import { rememberLocal, importHistory } from '../server/projects.mjs'
import { historyFollower } from '../server/follow.mjs'
import { continuations, resumeCLI } from '../server/continuation.mjs'
import { target } from '../server/phone-bridge.mjs'
import { readCodex } from '../server/codex-history.mjs'
import { codeArgs } from '../server/claude-code.mjs'

async function fixture(t, source = 'codex', actions = {}) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'okh-original-')))
  const s = database(home)
  t.after(() => {
    s.db.close()
    rmSync(home, { force: true, recursive: true })
  })
  const project = await rememberLocal(s, home)
  const uuid = uid()
  const agent = source === 'claude' ? 'claude-history' : source
  const key = source === 'antigravity' ? hash('agy:antigravity:' + uuid) : uid()
  const title = '测试原会话'
  const native = { title, session: uuid, app: 'antigravity', uuid }
  const messages = [
    { author: 'me', body: '请确认项目里的草稿是否能恢复。' },
    { author: agent, body: '可以恢复。' },
  ]
  const read = async () => ({ title, messages: structuredClone(messages), agent, native })
  const { id } = await importHistory(s, project, source, key, read)
  const follow = historyFollower(s, read)
  const sent = []
  const service = continuations(s, { project: () => project }, follow, new Set(), {
    control: async (input) => {
      sent.push(input)
      return input.command === 'stop' ? 'stopped' : 'sent'
    },
    resume: async () => assert.fail('unexpected CLI'),
    ...actions,
  })
  const request = () => ({
    id,
    key: uid(),
    command: 'send',
    through: s.room(id).origin.through,
    body: '下一步？',
    expectedMember: agent,
  })
  const mode = () => service.describe(s.room(id))
  return { s, mode, id, sent, request, native, messages, project, follow, ...service }
}

test('Mac window check never forwards a draft, changes a model or sends', { skip: process.platform !== 'darwin' }, async (t) => {
  for (const agent of ['codex', 'antigravity']) {
    const calls = []
    const f = await fixture(t, agent, { control: async (input) => {
      calls.push(input)
      return 'ready'
    } })
    const request = { ...f.request(), command: 'inspectWindow', body: undefined }
    await assert.rejects(f.submit({ ...request, body: '禁止传给原端' }))
    assert.deepEqual(await f.submit(request), { id: f.id, outcome: 'ready' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].command, 'inspectWindow')
    assert.equal(calls[0].agent, agent)
    assert(!('text' in calls[0]) && !('choice' in calls[0]))
    assert(!f.mode().busy)
    assert.equal(f.s.read(f.id).length, 2)
  }
})

test('only completed Codex connector turns identify a pair of replies, without copying tool data', async () => {
  const project = { path: process.cwd() }
  const turns = ['send_message_to_thread', 'create_thread'].map((name, i) => ({
    id: String(i),
    status: 'completed',
    startedAt: 20 - i,
    items: [
      { type: 'functionCallOutput', namespace: 'codex_app', name, output: 'private test data' },
      { type: 'agentMessage', phase: 'final_answer', text: 'example reply ' + i },
    ],
  }))
  const run = (fn) =>
    fn(async (method) => {
      if (method === 'thread/list') return { data: [{ id: 'example', cwd: project.path, source: 'vscode' }] }
      assert.equal(method, 'thread/turns/list')
      return { data: turns.slice() }
    })
  const read = () =>
    readCodex(
      project,
      'example',
      false,
      {
        last: { author: 'codex', body: 'example reply 0', at: 20000 },
      },
      run,
    )
  const history = await read()
  assert.equal(history.native.appActions, true)
  assert.doesNotMatch(JSON.stringify(history), /private test data/)
  turns[1].status = 'interrupted'
  assert.equal((await read()).native.appActions, false)
  turns[1].status = 'completed'
  turns[1].items[0].namespace = 'other'
  assert.equal((await read()).native.appActions, false)
  turns.pop()
  assert.equal((await read()).native.appActions, false)
})

test('desktop app actions without user bubbles require two distinct replies and a unique title', () => {
  const room = { id: 'local', origin: { source: 'codex', id: 'original' } }
  const title = 'Connector test'
  const snap = { native: { title, appActions: true, client: 'vscode' } }
  const replies = ['first reply', 'second reply']
  const s = { recent: () => replies.map((body) => ({ author: 'codex', body })), rooms: () => [room] }
  assert.deepEqual(target(s, room, snap).anchors, replies)
  assert.throws(() => target(s, room, { native: { title, client: 'vscode' } }), /足够/)
  assert.throws(() => target(s, room, { native: { title, client: 'cli', appActions: true } }), /足够/)
  assert.throws(
    () =>
      target({ ...s, rooms: () => [{ topic: title, origin: { source: 'codex', id: 'other' } }] }, room, snap),
    /同名/,
  )
  replies[1] = replies[0]
  assert.throws(() => target(s, room, snap), /足够/)
  replies.pop()
  assert.throws(() => target(s, room, snap), /足够/)
})

test('default sends only to the verified window, with deduplicated delayed echoes and scoped quotes', async (t) => {
  const { s, id, mode, sent, request, native, submit, messages, follow, project } = await fixture(t)
  assert.equal(mode().mode, 'original')
  const req = {
    ...request(),
    quotes: [{ seq: s.read(id)[0].seq, text: '草稿', comment: '只读检查' }],
    title: 'wrong',
    threadId: uid(),
    agent: 'other',
  }
  const response = await submit(req)
  assert.equal(response.echoed, false)
  assert.deepEqual(await submit(req), response)
  await assert.rejects(submit({ ...req, body: 'different' }), /已提交/)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].title, native.title)
  assert.equal(sent[0].threadId, s.room(id).origin.id)
  assert.notEqual(sent[0].threadId, req.threadId)
  assert.equal(sent[0].agent, 'codex')
  assert.match(sent[0].text, /只读检查/)
  assert.equal(s.read(id).length, 2)
  messages.push({ author: 'me', body: sent[0].text }, { author: 'codex', body: '原端回答' })
  const snapshot = await follow(project, id, undefined, false, true)
  assert(!JSON.stringify(snapshot).includes(native.session))
  await follow(project, id)
  assert.equal(s.read(id).length, 4)
  assert.equal(mode().mode, 'original')
})

test('a forced fresh read rejects stale drafts, changed destinations, attachments, archived or conflicting turns', async (t) => {
  const { s, id, project, request, submit, sent, messages, follow, choose, mode } = await fixture(t)
  await follow(project, id)
  const before = request()
  messages.push({ author: 'me', body: '在原端刚发的新消息，足够长。' })
  await assert.rejects(submit(before), /更新/)
  await assert.rejects(submit({ ...request(), expectedMember: 'dsh' }), /更新/)
  await assert.rejects(submit({ ...request(), files: [{}] }), /文字/)
  choose({ ...request(), mode: 'independent' })
  assert.equal(mode().mode, 'independent')
  await assert.rejects(submit(request()), /更新/)
  choose({ ...request(), mode: 'original' })
  messages[0].body = '出现分歧'
  await assert.rejects(submit(request()), /分歧/)
  const r = s.room(id)
  r.origin.archived = true
  s.save(r)
  assert(!mode().available)
  await assert.rejects(submit(request()))
  assert.equal(sent.length, 0)
})

test('Antigravity is bound to the original UUID, can steer and stop, and rejects a different target', async (t) => {
  const { sent, request, submit, native, messages } = await fixture(t, 'antigravity')
  messages.push({ author: 'me', body: '原端正在运行' })
  await assert.rejects(submit(request()), /更新/)
  await submit(request())
  assert.equal(sent[0].uuid, native.uuid)
  assert(sent[0].pending)
  await submit({ ...request(), command: 'stop' })
  assert.equal(sent[1].command, 'stop')
  native.uuid = uid()
  await assert.rejects(submit(request()), /窗口/)
  assert.equal(sent.length, 2)
})

test('native writes exclude competing requests and mode changes, and never fall back to a local send', async (t) => {
  const ready = Promise.withResolvers()
  const wait = Promise.withResolvers()
  const { submit, request, choose, mode, s, id } = await fixture(t, 'codex', {
    control: async () => {
      ready.resolve()
      return wait.promise
    },
  })
  const first = request()
  const task = submit(first)
  await ready.promise
  assert(mode().busy)
  await assert.rejects(submit(request()), /稍候/)
  assert.throws(() => choose({ ...request(), mode: 'independent' }), /变化/)
  wait.reject(Error('未确认'))
  await assert.rejects(task, /未确认/)
  await assert.rejects(submit(first), /已提交/)
  assert.equal(s.read(id).length, 2)
  assert(!mode().busy)
})

test('Claude opt-in and idle gates, trusted session only, mirrored success; WorkBuddy stays independent', async (t) => {
  const f = await fixture(t, 'claude', {
    resume: async (o, native, cwd, text, method) => {
      assert.equal(native.session, f.native.session)
      assert.equal(method, 'claude.ai')
      assert.equal(cwd, f.project.path)
      f.messages.push({ author: 'me', body: text }, { author: 'claude-history', body: '收到' })
    },
  })
  await assert.rejects(f.submit(f.request()), /启用/)
  f.s.set('claude-method', 'claude.ai')
  f.native.running = true
  await assert.rejects(f.submit(f.request()), /仍在运行/)
  f.native.running = false
  assert((await f.submit({ ...f.request(), session: uid() })).echoed)
  assert.equal(f.s.read(f.id).at(-1).body, '收到')
  const w = await fixture(t, 'workbuddy')
  assert.equal(w.mode().mode, 'independent')
  await assert.rejects(w.submit(w.request()))
})

test('CLI adapters use exact IDs and bounded project permissions, never most-recent or prompt in argv', async () => {
  const cwd = realpathSync.native(tmpdir()),
    uuid = uid(),
    prompt = '合成消息\n第二行'
  const calls = []
  const capture = (...args) => calls.push(args)
  const adapters = { print: capture, claude: capture, codex: capture, isIdle: async () => true }
  const run = (source, id, native, opts = adapters) =>
    resumeCLI({ source, id }, native, cwd, prompt, 'claude.ai', opts)
  await run('codex', uuid, { client: 'cli' })
  assert.equal(calls[0][0].resume, uuid)
  assert.equal(calls[0][0].sandbox, 'read-only')
  await run('claude', hash('cli:' + uuid), { session: uuid, cwd })
  const { options } = calls[1][0]
  const flags = codeArgs('default', undefined, true, options.resume)
  assert.equal(flags[flags.indexOf('--resume') + 1], uuid)
  assert(!flags.includes('--no-session-persistence'))
  assert(codeArgs('default', undefined, true).includes('--no-session-persistence'))
  assert.throws(() => codeArgs('default', undefined, false, uuid))
  await run('dsh', hash('dsh:session-' + uuid), { session: 'session-' + uuid })
  assert.deepEqual(calls[2][1], [
    'headless',
    '--session-id',
    'session-' + uuid,
    '--permission-mode',
    'read-only',
    '--approval-policy',
    'never',
    '-',
  ])
  assert.equal(calls[2][3], prompt)
  const agent = { app: 'antigravity-cli', uuid }
  const id = hash('agy:antigravity-cli:' + uuid)
  await run('antigravity', id, agent)
  assert.equal(calls[3][1][1], uuid)
  assert(calls[3][1].includes('--sandbox'))
  assert.equal(JSON.parse(calls[3][3]).message.content, prompt)
  await assert.rejects(run('antigravity', id, agent, { ...adapters, isIdle: async () => false }))
  await assert.rejects(run('antigravity', id, { ...agent, uuid: uid() }))
  await assert.rejects(run('claude', 'other', { session: uuid, cwd: '/other' }))
  await assert.rejects(run('dsh', uuid, { session: 'session-' + uuid }))
  for (const client of ['vscode', 'appServer'])
    await assert.rejects(run('codex', uuid, { client, turn: uid() }))
  assert.equal(calls.length, 4)
})

test('explicit CLI model and effort reach the pinned native session only', async (t) => {
  const calls = []
  const f = await fixture(t, 'claude', { resume: (origin) => calls.push(origin) })
  f.s.set('claude-method', 'test')
  const engine = {
    project: () => f.project,
    select: (agents, models) => {
      assert.deepEqual(agents, ['claude-code'])
      assert.equal(models['claude-code'], 'sonnet')
      return models
    },
    reasoning: (_, model, effort) => {
      assert.equal(model, 'sonnet')
      assert.equal(effort, 'medium')
      return effort
    },
  }
  const service = continuations(f.s, engine, f.follow, new Set(), {
    resume: (origin) => calls.push(origin),
  })
  const choice = { model: 'sonnet', effort: 'medium' }
  const select = { ...f.request(), mode: 'original', ...choice }
  assert.throws(() => service.choose({ ...select, through: 0 }), /状态已变化/)
  service.choose(select)
  assert.equal(f.mode().mode, 'original')
  assert.deepEqual(f.mode().choice, choice)
  await service.submit(f.request())
  assert.deepEqual(calls[0].choice, choice)
  assert.deepEqual(f.s.room(f.id).models, {})
  const args = []
  const capture = (...v) => args.push(v)
  const adapters = { claude: capture, codex: capture, print: capture, isIdle: async () => true }
  const cwd = f.project.path, uuid = uid()
  for (const [source, id, native, model] of [
    ['claude', hash('cli:' + uuid), { session: uuid, cwd }, 'sonnet'],
    ['codex', uuid, { client: 'cli', model: 'previous' }, 'next'],
    ['antigravity', hash('agy:antigravity-cli:' + uuid), { app: 'antigravity-cli', uuid }, 'gemini-4-neon'],
  ]) {
    await resumeCLI({ source, id, choice: { model, effort: 'medium' } }, native, cwd, 'hello', 'test', adapters)
  }
  assert.equal(args[0][0].model, 'sonnet')
  assert.equal(args[0][0].effort, 'medium')
  assert.equal(args[1][0].model, 'next')
  assert.equal(args[1][0].effort, 'medium')
  assert.equal(args[2][1][args[2][1].indexOf('--model') + 1], 'gemini-4-neon-medium')
})

test('replacing a diverged mirror keeps its destination even when the old copy becomes independent', async (t) => {
  for (const source of ['antigravity', 'codex']) {
    for (const mode of ['independent', 'original']) {
      const { s, id, project, choose, request, messages, describe, sent } =
        await fixture(t, source, { sidecar: { send: async () => assert.fail('unexpected send') } })
      if (source === 'antigravity') choose({ ...request(), mode: 'original', sidecar: true })
      choose({ ...request(), mode })
      const { id: thread, through } = s.room(id).origin
      messages[1].body = '原端调整过的回答'
      const fresh = await importHistory(s, project, source, thread,
        async () => ({ agent: source, title: '同步完成', messages }), false, null, { id, through })
      assert.equal(describe(s.room(fresh.id)).mode, mode)
      if (source === 'antigravity') assert.equal(describe(s.room(fresh.id)).channel, 'sidecar')
      assert.equal(describe(s.room(id)).mode, 'independent')
      assert.deepEqual(sent, [])
    }
  }
})

test('resolving a diverged mirror preserves the previous version and rejects stale recovery', async (t) => {
  const { id, s, messages, project, follow, request } = await fixture(t)
  const { id: thread } = s.room(id).origin
  const previous = s.read(id)
  messages[1].body = '原端修改后的回答'
  await assert.rejects(follow(project, id), /分歧/)
  const restore = (through, body = messages) =>
    importHistory(s, project, 'codex', thread,
      async () => ({ title: '重新同步', messages: body, agent: 'codex' }), false, null, { id, through })
  await assert.rejects(restore(0), /变化/)
  await assert.rejects(restore(request().through, []), /没有可保存/)
  assert(!s.room(id).origin.detached)
  const fresh = await restore(request().through)
  assert.notEqual(fresh.id, id)
  assert.equal(s.room(id).origin.detached, true)
  assert.deepEqual(s.read(id), previous)
  assert.equal(s.read(fresh.id)[1].body, messages[1].body)
  assert.equal((await importHistory(s, project, 'codex', thread)).id, fresh.id)
})

for (const source of ['codex', 'antigravity']) {
  test(source + ' desktop model and effort changes stay in the same window, even on errors', async (t) => {
    const f = await fixture(t, source)
    const choices = []
    const service = continuations(f.s, {
      project: () => f.project,
      select: (_, models) => models,
      reasoning: (_, model, effort) => effort,
    }, f.follow, new Set(), {
      control: async ({ choice, command, text }) => {
        choices.push(choice)
        if (command === 'applyModel') assert.equal(text, '')
        if (choice.effort === 'medium') throw Error('未确认选中')
        return command === 'applyModel' ? 'ready' : 'sent'
      },
      resume: () => assert.fail('desktop must not invoke CLI'),
    })
    const thread = f.s.room(f.id).origin.id
    const model = source === 'codex' ? 'gpt-sample' : 'gemini-sample'
    const before = f.s.read(f.id)
    for (const [name, effort] of [[model, 'medium'], [model, 'high'], [model + '-next', 'high']]) {
      const req = { ...f.request(), command: 'applyModel' }
      service.choose({ ...req, mode: 'original', model: name, effort })
      const count = choices.length
      if (effort === 'medium') await assert.rejects(service.submit(req), /未确认选中/)
      else {
        assert.equal((await service.submit(req)).outcome, 'ready')
        assert.equal((await service.submit(req)).outcome, 'ready')
      }
      assert.equal(choices.length, count + 1)
      assert.deepEqual(choices.at(-1), { model: name, effort })
      assert.equal(f.mode().channel, 'window')
      assert.equal(f.s.room(f.id).origin.id, thread)
      assert.deepEqual(f.s.read(f.id), before)
    }
    for (const effort of ['low', 'medium', 'high']) {
      const req = f.request()
      service.choose({ ...req, mode: 'original', model, effort })
      assert.equal(f.mode().channel, 'window')
      if (effort === 'medium') await assert.rejects(service.submit(req), /未确认选中/)
      else await service.submit(req)
      assert.deepEqual(choices.at(-1), { model, effort })
      assert.equal(f.s.room(f.id).origin.id, thread)
    }
    service.choose({ ...f.request(), mode: 'original', inherit: true })
    assert.equal(f.mode().choice, undefined)
    assert.equal(f.s.rooms().length, 1)
  })
}

test('a desktop send never invokes CLI when the original client cannot confirm its UI', async (t) => {
  for (const agent of ['codex', 'antigravity']) {
    let attempts = 0
    const service = await fixture(t, agent, {
      control: async () => {
        attempts++
        throw Error('窗口不可用')
      },
    })
    const message = service.request()
    await assert.rejects(service.submit(message), /窗口不可用/)
    await assert.rejects(service.submit(message), /核对原会话/)
    assert.equal(attempts, 1)
    assert.equal(service.mode().channel, 'window')
    assert.equal(service.s.read(service.id).length, 2)
  }
})

test('direct Codex continuation never falls back, consumes the override and follows a peer turn', async (t) => {
  const calls = []
  const shared = {
    owns: () => false,
    async submit(input) {
      calls.push(input)
      if (calls.length === 1) throw Object.assign(Error('其他客户端正在使用'), { status: 409 })
      f.messages.push({ author: 'me', body: input.text }, { author: 'codex', body: 'OK' })
      return { outcome: 'sent' }
    },
  }
  const f = await fixture(t, 'codex', { shared, control: () => assert.fail('no window') })
  const room = f.s.room(f.id)
  const target = { id: f.id, mode: 'original', expectedMember: 'codex', through: room.origin.through }
  const service = continuations(
    f.s,
    {
      project: () => f.project,
      select: (_, models, desktop) => {
        assert(desktop)
        return models
      },
      reasoning: (_, model, effort) => effort,
    },
    f.follow,
    new Set(),
    { shared, control: () => assert.fail('no window'), resume: () => assert.fail('no CLI') },
  )
  assert.equal(f.mode().channel, 'appServer')
  service.choose({ ...target, model: 'gpt-test', effort: 'low' })
  await assert.rejects(service.submit(f.request()), /其他客户端/)
  assert.equal(f.mode().choice.effort, 'low')
  const req = f.request()
  const res = await service.submit(req)
  assert(res.echoed)
  assert.deepEqual(await service.submit(req), res)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].threadId, room.origin.id)
  assert.equal(calls[1].choice.model, 'gpt-test')
  assert.equal(f.mode().choice, undefined)
  f.messages.push({ author: 'me', body: 'peer' }, { author: 'codex', body: 'reply' })
  await f.follow(f.project, f.id, undefined, true, true)
  assert.equal(f.s.recent(f.id, 1)[0].body, 'reply')
})

test('Sidecar requires an explicit local desktop channel and a verified idle original', async (t) => {
  const sends = []
  const sidecar = { send: async (_, ...args) => sends.push(args) }
  const f = await fixture(t, 'antigravity', { sidecar })
  const choose = (enabled) => f.choose({ ...f.request(), mode: 'original', sidecar: enabled })
  const request = () => ({ ...f.request(), channel: 'sidecar' })
  assert.equal(f.mode().channel, 'window')
  assert.equal(f.mode().sidecarAvailable, true)
  await assert.rejects(f.submit(request()), /方式/)
  choose(true)
  assert.equal(f.mode().channel, 'sidecar')
  assert.equal(f.mode().tunable, false)
  await assert.rejects(f.submit(f.request()), /方式/)
  for (const command of ['stop', 'inspectWindow', 'applyModel'])
    await assert.rejects(f.submit({ ...request(), command }), /Sidecar/)
  const turn = request()
  assert.equal((await f.submit(turn)).outcome, 'sent')
  await f.submit(turn)
  assert.deepEqual(sends, [[f.native.uuid, turn.body]])
  sidecar.send = async () => { throw Error('offline') }
  const failed = request()
  await assert.rejects(f.submit(failed), /offline/)
  await assert.rejects(f.submit(failed), /已提交/)
  f.messages.push({ author: 'me', body: turn.body })
  await assert.rejects(f.submit(request()), /更新/)
  await assert.rejects(f.submit(request()), /仍在运行/)
  const stale = request()
  choose(false)
  await assert.rejects(f.submit(stale), /方式/)
  assert.equal(f.sent.length, 0)
  const c = await fixture(t, 'codex', { sidecar })
  assert.throws(() => c.choose({ ...c.request(), mode: 'original', sidecar: true }), /Sidecar/)
})
