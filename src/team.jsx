import React, { useEffect, useRef, useState } from 'react'
import {
  Check,
  CircleHelp,
  FileDiff,
  CircleDashed,
  LoaderCircle,
  Minus,
  Plus,
  Rocket,
  RotateCcw,
  ShieldCheck,
  SkipForward,
  Square,
  Trash2,
  TriangleAlert,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { Avatar, Button, Project, Sheet } from './common'

// A member may change files only through Codex. Mirrors engine.mjs `writer`.
export const canWrite = (agent, id) => {
  const a = agent(id)
  return (agent(a?.provider)?.provider || a?.provider || id) === 'codex'
}

/* ---------- Home: pick one member to chat, or 2–4 to form a team ---------- */

export function MemberPicker({
  options,
  picked,
  team,
  setTeam,
  pick,
  lead,
  setLead,
  discuss,
  setDiscuss,
  agent,
}) {
  return (
    <div className="member-picker">
      <div className="mode-switch" role="radiogroup" aria-label="对话方式">
        <button type="button" role="radio" aria-checked={!team} onClick={() => setTeam(false)}>
          <UserRound size={15} />
          单聊
        </button>
        <button type="button" role="radio" aria-checked={team} onClick={() => setTeam(true)}>
          <UsersRound size={15} />
          群聊
        </button>
      </div>
      <div className="member-chips" role="group" aria-label={team ? '选择 2 到 4 位群成员' : '选择对话成员'}>
        {options.map(({ a, disabled }) => {
          const on = picked.includes(a.id)
          return (
            <button
              type="button"
              key={a.id}
              className={'member-chip' + (on ? ' on' : '')}
              aria-pressed={on}
              disabled={disabled}
              title={disabled ? a.name + ' 不能加入群聊' : a.name}
              onClick={() => pick(a.id)}
            >
              <Avatar id={a.id} />
              <span className="cut">{a.name}</span>
              {team && on && <Check size={14} className="tick" />}
            </button>
          )
        })}
      </div>
      {team && (
        <div className="team-options">
          <div className="mode-switch small" role="radiogroup" aria-label="讨论方式">
            <button type="button" role="radio" aria-checked={!discuss} onClick={() => setDiscuss(false)}>
              各自回答
            </button>
            <button type="button" role="radio" aria-checked={discuss} onClick={() => setDiscuss(true)}>
              讨论出方案
            </button>
          </div>
          {discuss && picked.length > 0 && (
            <select aria-label="汇总人" value={lead} onChange={(ev) => setLead(ev.target.value)}>
              {picked.map((id) => (
                <option key={id} value={id}>
                  由 {agent(id).name} 汇总
                </option>
              ))}
            </select>
          )}
          <small>
            {picked.length < 2
              ? '再选 ' + (2 - picked.length) + ' 位成员'
              : discuss
                ? '先各答，再互评，最后汇总分工。之后可以一键让大家开工。'
                : '大家并行回答同一条消息，输入 @ 可以点名。'}
          </small>
        </div>
      )}
    </div>
  )
}

/* ---------- Group room: plan → confirm → members work in turn → verify ---------- */

const icons = {
  queued: CircleDashed,
  running: LoaderCircle,
  done: Check,
  failed: X,
  skipped: Minus,
}
const stateText = { queued: '等待', running: '执行中', done: '完成', failed: '失败', skipped: '未执行' }

// `steer` is given only while the run is live: skip a task that has not
// finished, or run the current one again so it sees the latest notes.
// What the verifier concluded. Runs from before 0.8.1 have no recorded verdict.
const verdictOf = (work) => (work.state === 'done' && !work.verifySkipped ? work.verdict?.state : undefined)
const verdictText = { passed: '通过', failed: '没有通过', unclear: '没有明确结论' }
const verdictIcon = { passed: Check, failed: X, unclear: CircleHelp }
const verdictClass = { passed: 'done', failed: 'failed', unclear: 'unclear' }
function Steps({ work, agent, verifying, steer }) {
  const verdict = verdictOf(work)
  const VerdictIcon = verdictIcon[verdict] || ShieldCheck
  return (
    <ol className="team-steps">
      {work.tasks.map((t) => {
        const Icon = icons[t.state]
        return (
          <li
            key={t.id}
            className={t.state}
            title={t.title + ' · ' + agent(t.target).name + ' · ' + (t.skipped ? '已跳过' : stateText[t.state])}
          >
            <Icon size={14} />
            <span className="cut">{t.title}</span>
            <small>
              {agent(t.target).name}
              {t.together ? ' · 同时' : ''}
            </small>
            {steer && t.state === 'running' && (
              <button
                className="step-action"
                aria-label={'带上补充重做「' + t.title + '」'}
                title="停下当前这次，带上最新的补充说明重做（已改的文件不会回滚）"
                onClick={() => steer(t.id, 'redo')}
              >
                <RotateCcw size={13} />
              </button>
            )}
            {steer && ['running', 'queued'].includes(t.state) && (
              <button
                className="step-action"
                aria-label={'跳过「' + t.title + '」'}
                title={t.state === 'running' ? '停下并跳过这项（已改的文件不会回滚）' : '跳过这项'}
                onClick={() => steer(t.id, 'skip')}
              >
                <SkipForward size={13} />
              </button>
            )}
          </li>
        )
      })}
      {work.verify && (
        <li className={verifying ? 'running' : verdictClass[verdict] || 'queued'}>
          {verifying ? <LoaderCircle size={14} /> : <VerdictIcon size={14} />}
          <span>验收{verdict ? ' · ' + verdictText[verdict] : ''}</span>
          <small>{agent(work.lead).name}</small>
          {steer && verifying && (
            <button
              className="step-action"
              aria-label="跳过验收"
              title="跳过验收，直接结束"
              onClick={() => steer('verify', 'skip')}
            >
              <SkipForward size={13} />
            </button>
          )}
        </li>
      )}
    </ol>
  )
}

export function Changes({ work, changes }) {
  const c = changes || work?.changes
  if (!c || (work && !work.isolated && work.access !== 'workspace-write')) return null
  if (!c.git) return <small className="team-changes">不是 Git 仓库，无法列出改动</small>
  if (!c.count) return <small className="team-changes">项目里没有未提交的改动</small>
  const additions = c.stat?.match(/([\d,]+) insertion(?:s)?\(\+\)/)?.[1],
    deletions = c.stat?.match(/([\d,]+) deletion(?:s)?\(-\)/)?.[1]
  return (
    <details className="team-changes">
      <summary>
        <FileDiff size={14} />
        <b>已编辑 {c.count} 个文件</b>
        {(additions || deletions) && (
          <span className="team-change-stat">
            {additions ? '+' + additions : ''} {deletions ? '-' + deletions : ''}
          </span>
        )}
        <span className="team-change-open">查看更改</span>
        <span className="team-change-count">{c.count} 处未提交的改动</span>
        {work?.baseline ? '（其中约 ' + work.baseline + ' 处开工前就有）' : ''}
      </summary>
      <ul>
        {c.files.map((f) => (
          <li key={f.path}>
            <code>{f.state}</code>
            <span className="cut">{f.path}</span>
          </li>
        ))}
        {c.count > c.files.length && <li>……共 {c.count} 项</li>}
      </ul>
      {c.stat && <pre>{c.stat}</pre>}
      <small>
        {work?.isolated ? '相对工作树起点，含新增文件，不含 Git 忽略的文件。' : '用 git diff 查看细节。'}
      </small>
    </details>
  )
}
function TreeActions({ work, act }) {
  const [action, choose] = useState('')
  const [busy, setBusy] = useState(false)
  const tree = work.tree
  if (!tree) return work.resolution ? <small>{work.resolution}</small> : null
  const applying = action === 'apply'
  const verdict = verdictOf(work)
  const title = tree.applied ? '重试清理' : applying ? '应用到项目' : '丢弃独立工作树'
  const close = () => {
    if (!busy) choose('')
  }
  async function submit() {
    setBusy(true)
    try {
      await act('teamTree', { action, treeId: tree.id, confirm: true })
      choose('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="team-head">
      <small className="cut" title={tree.branch}>
        独立工作树 · {tree.branch}
      </small>
      {work.ended && act && (
        <>
          <Button className="primary" onClick={() => choose('apply')}>
            {tree.applied ? '重试清理' : '应用到项目'}
          </Button>
          {!tree.applied && (
            <Button className="outline" onClick={() => choose('discard')}>
              丢弃
            </Button>
          )}
        </>
      )}
      {action && (
        <Sheet title={title} close={close}>
          <div className="switch-dialog">
            <b>{tree.branch}</b>
            {applying && !tree.applied && ['failed', 'unclear'].includes(verdict) && (
              <p className="form-error">验收{verdictText[verdict]}，请先看完验收意见再决定是否应用。</p>
            )}
            <p>
              {tree.applied
                ? '改动已应用。只清理工作树和临时分支，不会再次写入原项目。'
                : applying
                  ? '改动将作为未提交的修改写入原项目，随后删除临时工作树和分支。Git 忽略的文件不会复制。主工作区有改动或分支已变化时会停止。'
                  : '将永久删除该工作树、其中的所有本地文件和临时分支。原项目保持不变。'}
            </p>
            <footer>
              <Button disabled={busy} onClick={close}>
                取消
              </Button>
              <Button disabled={busy} className="primary" onClick={submit}>
                {busy ? '正在处理…' : tree.applied ? '确认清理' : applying ? '确认应用' : '确认丢弃'}
              </Button>
            </footer>
          </div>
        </Sheet>
      )}
    </div>
  )
}

export function TeamBar({ r, data, agent, act, plan }) {
  const work = r.work
  const linked = data.projects.find((p) => p.id === r.project)
  const spoke = r.messages.some((m) => m.author !== 'me')
  if (!data.local || r.state === 'closed') return null
  if (work?.state === 'running')
    return (
      <div className="team-bar running" role="status">
        <div className="team-head">
          <Rocket size={16} />
          <b>团队执行中</b>
          <small>
            {work.tasks.filter((t) => t.state === 'done').length} / {work.tasks.length}
            {work.access === 'workspace-write' ? ' · Codex 可改文件' : ' · 只读'}
            {work.notes?.length ? ' · ' + work.notes.length + ' 条补充说明' : ''}
          </small>
          <span className="spacer" />
          <Button className="outline" icon={Square} onClick={() => act('stop')}>
            停止
          </Button>
        </div>
        <Steps
          work={work}
          agent={agent}
          verifying={r.phase === 'verify'}
          steer={(task, op) => act('teamTask', { task, op })}
        />
        <Changes work={work} />
        <TreeActions key={work.id} work={work} act={act} />
      </div>
    )
  if (r.active || r.queue?.length) return null
  if (work && work.ended && (work.tree || Date.now() - work.ended < 36e5 * 12)) {
    const left = work.tasks.filter((t) => ['failed', 'skipped'].includes(t.state))
    const done = work.tasks.filter((t) => t.state === 'done').length
    const verdict = verdictOf(work)
    const doubtful = verdict === 'failed' || verdict === 'unclear'
    // The rework goes to whoever may edit files, otherwise to the last worker.
    const owner = work.tasks.findLast((t) => canWrite(agent, t.target)) || work.tasks.at(-1)
    return (
      <div className={'team-bar ' + (doubtful ? verdict : work.state)}>
        <div className="team-head">
          {work.state === 'done' && !doubtful ? <Check size={16} /> : <TriangleAlert size={16} />}
          <b>
            {work.state === 'done'
              ? { passed: '团队已完成，验收通过', failed: '验收没有通过', unclear: '已完成，验收没有明确结论' }[verdict] ||
                '团队已完成分工'
              : work.state === 'failed'
                ? '执行中断'
                : '已停止执行'}
          </b>
          <small>
            {done} / {work.tasks.length} 项完成
          </small>
          <span className="spacer" />
          {doubtful && (
            <Button
              className="primary"
              icon={RotateCcw}
              onClick={() =>
                plan({
                  resume: work.id,
                  rework: true,
                  tasks: [
                    {
                      title: '按验收意见返工',
                      spec: '逐条处理上次验收指出的问题，改完自己检查一遍。不成立的意见说明理由。',
                      target: owner.target,
                    },
                  ],
                })
              }
            >
              按意见返工
            </Button>
          )}
          {left.length > 0 && (
            <Button
              className="outline"
              onClick={() =>
                plan({
                  resume: work.id || work.started,
                  tasks: left.map(({ title, spec, target, together }) => ({ title, spec, target, together })),
                })
              }
            >
              继续未完成的 {left.length} 项
            </Button>
          )}
          <Button className="outline" icon={Rocket} onClick={() => plan()}>
            新一轮分工
          </Button>
        </div>
        {(work.state !== 'done' || doubtful) && <Steps work={work} agent={agent} />}
        <Changes work={work} />
        <TreeActions key={work.id} work={work} act={act} />
      </div>
    )
  }
  if (!spoke) return null
  return (
    <div className="team-bar idle">
      <div className="team-head">
        <Rocket size={16} />
        <b>讨论好了？</b>
        <small>
          {linked
            ? '让成员按分工在「' + linked.name + '」里把事情做完'
            : '关联本机项目后，成员可以按分工把事情做完'}
        </small>
        <span className="spacer" />
        {!linked && !r.contextSource && (
          <Project data={data} value="" change={(project) => act('linkProject', { project })} />
        )}
        {linked && (
          <Button className="primary" icon={Rocket} onClick={() => plan()}>
            让团队开工
          </Button>
        )}
      </div>
    </div>
  )
}

const blank = () => ({ title: '', spec: '', target: '' })
export function TeamPlan({ r, data, agent, run, close, initial }) {
  const members = r.members.filter((id) => !agent(id).disabled && (agent(id).models || agent(id).persona))
  const planners = members.filter((id) => agent(id).canCoordinate)
  const fallback = members.find((id) => canWrite(agent, id)) || members[0]
  const [selected, setLead] = useState(r.work?.lead || r.lead || members[0])
  const lead = members.includes(selected) ? selected : members[0]
  const planner = planners.includes(lead) ? lead : planners[0]
  const [tasks, setTasks] = useState(
    () =>
      initial?.tasks ||
      r.plan?.map(({ title, spec, target, together }) => ({ title, spec, target, together })) ||
      null,
  )
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [write, setWrite] = useState(false)
  const [confirmed, confirm] = useState(false)
  const [verify, setVerify] = useState(true)
  const [tree, setTree] = useState(null)
  const [isolate, setIsolate] = useState(true)
  const [available, setAvailable] = useState(false)
  const [dirtyOk, allowDirty] = useState(false)
  const [scope] = useState({ id: r.id, project: r.project })
  const project = data.projects.find((p) => p.id === scope.project)
  const changed = !project || project.offline || r.id !== scope.id || r.project !== scope.project
  const writers = (tasks || []).some((t) => canWrite(agent, t.target))
  const writing = write && writers
  useEffect(() => {
    if (!writing || changed) return
    let cancelled = false
    setError('')
    setTree(null)
    allowDirty(false)
    confirm(false)
    run('teamCheck', { ...scope, isolated: isolate })
      .then((value) => {
        if (cancelled) return
        if (isolate) setAvailable(!!value.base)
        if (isolate && !value.base && !r.work?.tree) setIsolate(false)
        else setTree(value)
      })
      .catch((err) => !cancelled && setError(err.message))
    return () => {
      cancelled = true
    }
  }, [writing, changed, isolate, r.work?.tree?.id])
  const risky = writing && !isolate && tree && (!tree.git || tree.count > 0)
  // The confirmation sits below the task list; bring it into view when needed.
  const confirmRow = useRef()
  useEffect(() => {
    if (writing) confirmRow.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [writing, risky])
  const ready =
    !changed &&
    !busy &&
    tasks?.length > 0 &&
    tasks.every((t) => t.title.trim() && members.includes(t.target)) &&
    (!writing || (confirmed && tree?.projectKey && (!risky || dirtyOk)))
  async function split() {
    setBusy('plan')
    setError('')
    try {
      const v = await run('coordinate', { id: scope.id, mode: 'plan', leader: planner })
      setLead(planner)
      setTasks(v.drafts.map(({ title, spec, target, together }) => ({ title, spec, target, together })))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }
  async function start(ev) {
    ev.preventDefault()
    if (!ready) return
    setBusy('run')
    setError('')
    try {
      await run('teamRun', {
        ...scope,
        projectKey: writing ? tree.projectKey : undefined,
        resume: initial?.resume,
        tasks: tasks.map(({ title, spec, target }, i) => ({
          title: title.trim(),
          spec: spec.trim() || title.trim(),
          target,
          ...(pairs[i].on ? { together: true } : {}),
        })),
        access: writing ? 'workspace-write' : 'read-only',
        confirmWrite: writing && confirmed,
        isolated: writing && isolate,
        ...(writing && isolate && { base: tree.base, ref: tree.ref, treeId: tree.treeId }),
        allowDirty: writing && dirtyOk,
        lead,
        verify,
      })
      close()
    } catch (err) {
      setError(err.message)
      setWrite(false)
      setBusy('')
    }
  }
  // Reading tasks of different members may run side by side. Writing never does.
  const pairs = []
  for (const [i, t] of (tasks || []).entries()) {
    const writes = (x) => writing && canWrite(agent, x.target)
    const before = pairs[i - 1]
    const can = i > 0 && !writes(t) && !writes(tasks[i - 1]) && !before.members.includes(t.target)
    const on = can && !!t.together
    pairs.push({ can, on, members: on ? [...before.members, t.target] : [t.target] })
  }
  const edit = (i, patch) => setTasks(tasks.map((t, n) => (n === i ? { ...t, ...patch } : t)))
  return (
    <Sheet title="让团队开工" close={close}>
      <form className="team-plan" onSubmit={start}>
        {!tasks ? (
          <div className="plan-start">
            <p>
              {planner
                ? '由一位成员把讨论结论拆成 1–5 项任务，或自己填写。'
                : '当前成员不支持自动拆分，请自己填写任务。'}
              确认后，成员会在「{project?.name}」里执行，每人做完在群里汇报。
            </p>
            <div className="row">
              {planner && (
                <>
                  <select
                    aria-label="拆分人"
                    value={planner}
                    disabled={!!busy}
                    onChange={(ev) => setLead(ev.target.value)}
                  >
                    {planners.map((id) => (
                      <option key={id} value={id}>
                        由 {agent(id).name} 拆分
                      </option>
                    ))}
                  </select>
                  <Button className="primary" disabled={!!busy || changed} onClick={split}>
                    {busy === 'plan' ? '正在拆分…' : '拆分任务'}
                  </Button>
                </>
              )}
              <Button disabled={!!busy || changed} onClick={() => setTasks([{ ...blank(), target: fallback }])}>
                自己写
              </Button>
            </div>
            {busy === 'plan' && <small className="typing">{agent(planner).name} 正在阅读讨论并拆分任务…</small>}
          </div>
        ) : (
          <>
            {initial?.resume && (
              <small>
                {initial.rework ? '返工时会带上验收意见、' : '继续时会带上'}
                此前的补充说明和已完成任务的汇报。请重新确认本轮权限。
              </small>
            )}
            <ol className="plan-tasks">
              {tasks.map((t, i) => (
                <li key={i}>
                  <span className="plan-index">{i + 1}</span>
                  <div className="plan-fields">
                    <div className="row">
                      <input
                        aria-label={'任务 ' + (i + 1) + ' 标题'}
                        name="title"
                        value={t.title}
                        maxLength={200}
                        placeholder="要做什么"
                        onChange={(ev) => edit(i, { title: ev.target.value })}
                      />
                      <select
                        aria-label={'任务 ' + (i + 1) + ' 负责人'}
                        value={t.target}
                        onChange={(ev) => edit(i, { target: ev.target.value })}
                      >
                        {members.map((id) => (
                          <option key={id} value={id}>
                            {agent(id).name}
                            {canWrite(agent, id) ? ' · 可改文件' : ' · 只读'}
                          </option>
                        ))}
                      </select>
                      <Button
                        icon={Trash2}
                        title="删除任务"
                        className="minor"
                        onClick={() => setTasks(tasks.filter((_, n) => n !== i))}
                      />
                    </div>
                    <textarea
                      aria-label={'任务 ' + (i + 1) + ' 范围与验收'}
                      name="spec"
                      rows={2}
                      maxLength={5000}
                      value={t.spec}
                      placeholder="范围与验收标准（选填）"
                      onChange={(ev) => edit(i, { spec: ev.target.value })}
                    />
                    {i > 0 && members.length > 1 && (
                      <label
                        className="check plan-together"
                        title={pairs[i].can ? undefined : '改文件的任务一个一个来，同一位成员也不能同时做两项'}
                      >
                        <input
                          type="checkbox"
                          checked={pairs[i].on}
                          disabled={!pairs[i].can}
                          onChange={(ev) => edit(i, { together: ev.target.checked })}
                        />
                        和上一项同时进行
                      </label>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            {tasks.length < 6 && (
              <Button
                icon={Plus}
                className="add-task"
                onClick={() => setTasks([...tasks, { ...blank(), target: fallback }])}
              >
                添加任务
              </Button>
            )}
            <fieldset className="plan-access" ref={confirmRow}>
              <legend>权限</legend>
              <label className={!write ? 'on' : ''}>
                <input type="radio" name="access" checked={!write} onChange={() => setWrite(false)} />
                <span>
                  只读
                  <small>成员读取项目，给出分析和改动建议；其中 Codex 还能运行不改文件的命令。</small>
                </span>
              </label>
              <label className={write ? 'on' : ''} aria-disabled={!writers}>
                <input
                  type="radio"
                  name="access"
                  disabled={!writers}
                  checked={write}
                  onChange={() => setWrite(true)}
                />
                <span>
                  允许 Codex 修改项目文件
                  <small>
                    {writers
                      ? '只对分给 Codex 的任务生效，限项目目录，不会提交、推送或切换分支。其他成员仍只读。'
                      : '没有分给 Codex 的任务。'}
                  </small>
                </span>
              </label>
              {writing && tree?.git && available && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={isolate}
                    disabled={!!r.work?.tree}
                    onChange={(ev) => {
                      setTree(null)
                      confirm(false)
                      setIsolate(ev.target.checked)
                    }}
                  />
                  <span>
                    在独立工作树里改（推荐）
                    <small>
                      {r.work?.tree
                        ? '继续使用 ' + r.work.tree.branch
                        : '从当前提交开始，不带入未提交的改动。验收后可应用或丢弃。'}
                    </small>
                  </span>
                </label>
              )}
              {writing && (
                <label className="check confirm-write">
                  <input type="checkbox" checked={confirmed} onChange={(ev) => confirm(ev.target.checked)} />
                  我确认允许 Codex 修改「{project?.name}」里的文件
                </label>
              )}
              {writing && !tree && !changed && !error && (
                <small className="tree-note">正在检查项目工作区…</small>
              )}
              {risky && (
                <div className="tree-warning">
                  <TriangleAlert size={16} />
                  <div>
                    <b>{tree.git ? '项目里已有 ' + tree.count + ' 处未提交的改动' : '这个项目不是 Git 仓库'}</b>
                    <small>
                      {tree.git
                        ? '团队的修改会和它们混在一起，事后不好区分。建议先提交或 git stash。'
                        : '改动无法用 git 检查或撤销，建议先初始化 Git 并提交一次。'}
                    </small>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={dirtyOk}
                        onChange={(ev) => allowDirty(ev.target.checked)}
                      />
                      我知道，仍然开工
                    </label>
                  </div>
                </div>
              )}
            </fieldset>
            <div className="row plan-verify">
              <label className="check">
                <input type="checkbox" checked={verify} onChange={(ev) => setVerify(ev.target.checked)} />
                全部完成后验收
              </label>
              {verify && (
                <select aria-label="验收人" value={lead} onChange={(ev) => setLead(ev.target.value)}>
                  {members.map((id) => (
                    <option key={id} value={id}>
                      由 {agent(id).name} 验收
                    </option>
                  ))}
                </select>
              )}
            </div>
          </>
        )}
        {(changed || error) && (
          <p role="alert" className="form-error">
            {changed ? '关联项目已变化，请重新打开分工并确认项目。' : error}
          </p>
        )}
        <footer>
          <small className={tasks && writing && (!confirmed || (risky && !dirtyOk)) ? 'needs' : ''}>
            {tasks && writing && !confirmed
              ? '勾选上方的「我确认允许 Codex 修改」后才能开始。'
              : tasks && risky && !dirtyOk
                ? '请先处理上方的未提交改动提醒。'
                : tasks
                  ? (pairs.some((p) => p.on) ? '勾选的只读任务同时进行，其余按顺序，共 ' : '按顺序执行，共 ') + (tasks.length + (verify ? 1 : 0)) + ' 次成员调用，使用各自的额度。'
                  : planner
                    ? '拆分会调用一次所选成员。'
                    : '手动分工不会调用成员。'}
          </small>
          <Button onClick={close}>取消</Button>
          {tasks && (
            <button className="primary" disabled={!ready} type="submit">
              {busy === 'run' ? '正在开始…' : '开始执行'}
            </button>
          )}
        </footer>
      </form>
    </Sheet>
  )
}

// Details pane: the latest run, kept after the bar above the composer is gone.
export function TeamTasks({ r, agent, act }) {
  const work = r.work
  if (!work) return <small>讨论出方案后，用「让团队开工」把任务分给成员。</small>
  return (
    <div className="team-tasks">
      <small>
        {verdictOf(work) && verdictOf(work) !== 'passed'
          ? '验收' + verdictText[verdictOf(work)]
          : { running: '执行中', done: '已完成', failed: '执行中断', stopped: '已停止' }[work.state]}{' '}
        ·{' '}
        {work.access === 'workspace-write' ? 'Codex 可改文件' : '只读'} ·{' '}
        {new Date(work.started).toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </small>
      <Steps work={work} agent={agent} verifying={r.phase === 'verify'} />
      <Changes work={work} />
      <TreeActions key={work.id} work={work} act={act} />
    </div>
  )
}
export function TeamAvatars({ ids }) {
  return (
    <span className="team-avatars">
      {ids.slice(0, 4).map((id) => (
        <Avatar id={id} key={id} />
      ))}
    </span>
  )
}
