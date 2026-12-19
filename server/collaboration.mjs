import * as orca from './orca.mjs'
import { check, line, uid } from './store.mjs'

const live = (t) => ['dispatched', 'blocked'].includes(t.state)
const finished = (t) => ['completed', 'failed', 'stopped', 'unknown'].includes(t.state)
const failure = (err) => (err.status ? err.message : '请到 Orca 核对任务状态')
const supported = (id) => orca.base.includes(id) || id === 'workbuddy'
export function collaboration(s, e, ops = orca) {
  const busy = new Set(),
    watches = new Map(),
    starting = new Map()
  const update = (id, patch) => s.saveTask({ ...s.task(id), ...patch })
  const project = (r) => {
    const p = e.project(r.project)
    check(p?.branch && !p.folder, '请选择有分支的 Git 项目')
    return p
  }
  const model = (r, t) => {
    check(
      supported(t.target) && e.roster().some((a) => a.id === t.target && a.native),
      '该成员未在 Orca 启用',
    )
    return e.select([t.target], t.model ? { [t.target]: t.model } : r.models)[t.target]
  }
  function ensureRun(r, p) {
    const key = 'run:' + r.id
    const old = s.get(key)
    if (old) return old
    if (!starting.has(key)) {
      starting.set(
        key,
        ops
          .prepareRun(p, r.topic)
          .then((run) => s.set(key, run))
          .finally(() => starting.delete(key)),
      )
    }
    return starting.get(key)
  }
  async function prepare(r, t, question) {
    const p = project(r)
    const selected = model(r, t)
    const effort = e.reasoning(t.target, selected, t.effort ?? r.efforts?.[t.target])
    update(t.id, { state: 'creating', model: selected, effort })
    try {
      const run = await ensureRun(r, p)
      const ref = await ops.prepareTask(run, t, question)
      return update(t.id, { ...ref, runId: run.runId, state: ref.gate ? 'gate' : 'ready' })
    } catch (err) {
      update(t.id, { state: 'unknown', error: failure(err) })
      throw err
    }
  }
  async function start(t, method) {
    check(t.state === 'ready' && ['worker', 'chat'].includes(method), '请先确认任务和执行方式')
    const p = project(s.room(t.meetingId))
    const run = s.get('run:' + t.meetingId)
    check(run?.runId === t.runId && t.taskId, '协调会话不匹配')
    update(t.id, { state: 'starting', method })
    try {
      const started =
        method === 'worker'
          ? await ops.dispatch(run, t, p, t.model)
          : await ops.startIsolatedChat(t, p, (patch) => update(t.id, patch))
      check(started?.dispatchId || started?.requestId, 'Orca 未返回派发编号')
      const task = update(t.id, { ...started, state: 'dispatched', startedAt: Date.now() })
      watch(task, 1400)
      return task
    } catch (err) {
      update(t.id, { state: 'unknown', error: failure(err) })
      throw err
    }
  }
  function watch(t, ms = 5000) {
    if (!live(t) || watches.has(t.id) || !(t.dispatchId || t.requestId)) return
    const timer = setTimeout(async () => {
      watches.delete(t.id)
      if (!live(s.task(t.id))) return
      try {
        await observe(t.id)
      } catch {}
      const current = s.task(t.id)
      if (live(current)) watch(current, current.state === 'blocked' || current.error ? 18000 : 6000)
    }, ms)
    timer.unref()
    watches.set(t.id, timer)
  }
  async function observe(id) {
    const t = s.task(id)
    check(t.kind === 'orca' && (t.dispatchId || t.requestId))
    if (!live(t) || busy.has(id)) return t
    busy.add(id)
    try {
      const run = s.get('run:' + t.meetingId)
      const data = t.dispatchId ? await ops.report(t) : await ops.reportChat(run, t)
      const patch = { ...data, error: null }
      if (Object.keys(patch).every((k) => (t[k] ?? null) === (patch[k] ?? null))) return t
      return update(id, patch)
    } catch (err) {
      const error = failure(err)
      if (t.error !== error) update(id, { error, state: err.status === 409 ? 'unknown' : t.state })
      throw err
    } finally {
      busy.delete(id)
      if (t.batch) void finish(t.batch)
    }
  }
  async function stop(t) {
    check(live(t) && t.dispatchId && !busy.has(t.id), '请等待进度同步完成')
    busy.add(t.id)
    try {
      await ops.stopWorker(t)
      const run = s.get('run:' + t.meetingId)
      await ops.cancelTask(run, t)
      return update(t.id, { state: 'stopped', error: null })
    } finally {
      busy.delete(t.id)
      if (t.batch) void finish(t.batch)
    }
  }
  const group = (id) => s.get('batch:' + id)
  async function finish(id) {
    const batch = group(id)
    if (!batch || batch.state !== 'running' || busy.has(id)) return
    const tasks = batch.tasks.map(s.task)
    if (!tasks.every(finished)) return
    busy.add(id)
    const save = (state, error) => s.set('batch:' + id, { ...batch, state, error })
    try {
      if (!tasks.some((t) => t.result)) return save('failed', '没有可汇总的回复，请查看任务状态。')
      save('summarizing')
      await e.coordinate(batch.room, 'digest', batch.leader, batch.tasks)
      save(tasks.every((t) => t.state === 'completed') ? 'completed' : 'partial')
    } catch (err) {
      save('partial', '结果已保留，自动汇总失败，可手动汇总。')
    } finally {
      busy.delete(id)
    }
  }
  async function launch(batch) {
    busy.add('launch:' + batch.id)
    try {
      const r = s.room(batch.room)
      const tasks = batch.tasks.map(s.task)
      await ensureRun(r, project(r))
      // Register every task in the same Run. One launch failure does not
      // prevent independent siblings from running or being inspected.
      const prepared = await Promise.allSettled(tasks.map((t) => prepare(r, t)))
      await Promise.allSettled(
        prepared.map(async (v, i) => {
          if (v.status === 'fulfilled') return start(v.value, v.value.method)
          if (s.task(tasks[i].id).state === 'pending')
            update(tasks[i].id, { state: 'unknown', error: failure(v.reason) })
        }),
      )
    } catch (err) {
      for (const task of batch.tasks.map(s.task))
        if (task.state === 'pending') update(task.id, { state: 'unknown', error: failure(err) })
    } finally {
      busy.delete('launch:' + batch.id)
      void finish(batch.id)
    }
  }
  function batch(a) {
    check(
      a.confirm === true && Array.isArray(a.items) && a.items.length >= 2 && a.items.length <= 5,
      '请确认 2 到 5 个任务',
    )
    let created = false
    const result = s.once('me', 'collaborate', line(a.key), () => {
      const r = s.room(a.id)
      project(r)
      check(!['running', 'summarizing'].includes(group(r.batch)?.state), '当前协作尚未结束')
      check(r.members.includes(a.leader) && supported(a.leader), '请选择会议内的统筹成员')
      const used = new Set(
        s
          .list('task:')
          .map((t) => t.draft)
          .filter(Boolean),
      )
      const id = uid()
      const tasks = a.items.map((input) => {
        const { target, title, spec, draft, method } = input
        check(['worker', 'chat'].includes(method), '请选择执行方式')
        if (draft) {
          check(!used.has(draft) && r.plan?.some((d) => d.id === draft), '草案重复或已更新')
          used.add(draft)
        }
        const selected = model(r, input)
        const t = s.makeTask({ kind: 'orca', meetingId: r.id, title, spec, target, draft })
        const effort = e.reasoning(target, selected, input.effort ?? r.efforts?.[target])
        update(t.id, { batch: id, method, model: selected, effort })
        return t.id
      })
      r.batch = id
      delete r.digest
      s.save(r)
      created = true
      return s.set('batch:' + id, {
        id,
        tasks,
        room: r.id,
        leader: a.leader,
        state: 'running',
        created: Date.now(),
      })
    })
    if (created) void launch(result)
    return result
  }
  function resume() {
    for (const t of s.list('task:')) {
      if (t.kind !== 'orca') continue
      if (t.batch && ['pending', 'ready'].includes(t.state))
        update(t.id, { state: 'unknown', error: '启动曾中断，未自动重发，请核对 Orca' })
      if (live(t)) watch(t, 2000)
    }
    for (const b of s.list('batch:')) {
      if (b.state === 'summarizing')
        s.set('batch:' + b.id, { ...b, state: 'partial', error: '汇总曾中断，请手动汇总。' })
      if (b.state === 'running') void finish(b.id)
    }
  }
  function close() {
    for (const timer of watches.values()) clearTimeout(timer)
    watches.clear()
  }
  return { batch, prepare, start, observe, stop, resume, close, busy, group }
}
