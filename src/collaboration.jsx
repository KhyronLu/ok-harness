import React, { useState } from 'react'
import { Plus, Trash2, Sparkles, GitFork } from 'lucide-react'
import { Button, Model, Sheet, shown } from './common'

export const methodFor = (id) => (['dsh', 'workbuddy'].includes(id) ? 'worker' : 'chat')
export function Execution({ value, change, label = '执行方式' }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
      <option value="chat">Orca 项目对话</option>
      <option value="worker">Orca Worker</option>
    </select>
  )
}
export function Planning({ who }) {
  const [started] = useState(Date.now)
  const [elapsed, set] = useState(0)
  React.useEffect(() => {
    const timer = setInterval(() => set(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [started])
  return (
    <div role="status" className="plan-status">
      <Sparkles size={16} />
      <span>
        {who} 正在拆分 · {elapsed} 秒
      </span>
      <small>生成后可修改，确认前不会派发。</small>
    </div>
  )
}
export function Collaboration({ r, data, agent, leader, close, run, showDetails }) {
  const project = data.projects.find((p) => p.id === r.project)
  const candidates = data.agents.filter((a) => shown(a) && a.native && a.models)
  const participants = candidates.filter((a) => r.members.includes(a.id))
  const choices = participants.concat(candidates.filter((a) => !participants.includes(a)))
  function blank(index, draft = {}) {
    const candidate = choices.find((a) => a.id === draft.target) || choices[index % choices.length]
    return {
      key: crypto.randomUUID(),
      draft: draft.id,
      title: draft.title || '',
      spec: draft.spec || '',
      target: candidate.id,
      method: methodFor(candidate.id),
      model: r.models[candidate.id] || candidate.model,
      effort: r.efforts?.[candidate.id] || '',
    }
  }
  const initial = (plan = []) => {
    const rows = plan.filter((d) => !r.tasks.some((t) => t.draft === d.id)).map((d, i) => blank(i, d))
    while (rows.length < 2) rows.push(blank(rows.length))
    return rows
  }
  const [items, set] = useState(() => initial(r.plan)),
    [error, warn] = useState(''),
    [busy, work] = useState('')
  const patch = (row, fields) => set((old) => old.map((t) => (row.key === t.key ? { ...t, ...fields } : t)))
  async function plan() {
    work('plan')
    warn('')
    try {
      const { drafts } = await run('coordinate', { mode: 'plan', leader, id: r.id })
      set(initial(drafts))
    } catch (err) {
      warn(err.message)
    } finally {
      work('')
    }
  }
  async function submit(ev) {
    ev.preventDefault()
    if (busy) return
    warn('')
    work('launch')
    try {
      await run('collaborate', { id: r.id, items, leader, confirm: true })
      close()
      showDetails()
    } catch (err) {
      warn(err.message)
    } finally {
      work('')
    }
  }
  return (
    <Sheet title="Orca 协同执行" close={close}>
      <form onSubmit={submit} className="batch">
        <div className="row">
          <b className="cut">
            {project.name} / {project.branch}
          </b>
          {!items.some((t) => t.title || t.spec) && (
            <Button icon={Sparkles} disabled={!!busy} onClick={plan}>
              {busy === 'plan' ? '正在拆分…' : '让 ' + agent(leader).name + ' 拆分'}
            </Button>
          )}
        </div>
        {busy === 'plan' && <Planning who={agent(leader).name} />}
        <small>
          每项任务从当前分支的已提交版本创建独立工作树。只发送下面的任务说明，完成后由 {agent(leader).name}{' '}
          汇总，不自动合并。
        </small>
        {items.map((t, i) => (
          <fieldset key={t.key} disabled={!!busy}>
            <div className="row">
              <b>任务 {i + 1}</b>
              <input
                required
                aria-label={'任务名称 ' + (i + 1)}
                placeholder="任务名称"
                value={t.title}
                maxLength={200}
                onChange={(e) => patch(t, { title: e.target.value })}
              />
              {items.length > 2 && (
                <Button
                  title={'移除任务 ' + (i + 1)}
                  icon={Trash2}
                  onClick={() => set(items.filter((item) => item !== t))}
                />
              )}
            </div>
            <textarea
              rows={3}
              aria-label={'任务说明 ' + (i + 1)}
              required
              value={t.spec}
              maxLength={5000}
              placeholder="要做什么，如何验收"
              onChange={(e) => patch(t, { spec: e.target.value })}
            />
            <div className="assignment">
              <select
                aria-label={'负责人 ' + (i + 1)}
                value={t.target}
                onChange={(e) => {
                  const id = e.target.value
                  patch(t, {
                    target: id,
                    method: methodFor(id),
                    model: r.models[id] || agent(id).model,
                    effort: r.efforts?.[id] || '',
                  })
                }}
              >
                {choices.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <Model
                agent={agent(t.target)}
                value={t.model}
                effort={t.effort}
                change={(model, effort) => patch(t, { model, effort })}
              />
              <Execution
                label={'执行方式 ' + (i + 1)}
                value={t.method}
                change={(method) => patch(t, { method })}
              />
            </div>
          </fieldset>
        ))}
        {items.length < 5 && (
          <Button icon={Plus} disabled={!!busy} onClick={() => set([...items, blank(items.length)])}>
            再加一项
          </Button>
        )}
        <small>
          项目对话会核对 Orca 的消息回执和回答。Worker 通过 Orca 原生派发，可能需要你在 Orca 确认权限。
        </small>
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button disabled={!!busy} onClick={close}>
            取消
          </Button>
          <button className="primary" disabled={!!busy}>
            <GitFork size={16} />
            {busy === 'launch' ? '派发中…' : '确认并行执行 ' + items.length + ' 项'}
          </button>
        </footer>
      </form>
    </Sheet>
  )
}
