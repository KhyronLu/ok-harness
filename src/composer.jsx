import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GeminiModel } from './gemini-model'
import { MemorySheet } from './memory'
import {
  BookOpen,
  AtSign,
  ArrowUp,
  Square,
  Plus,
  Mic,
  MicOff,
  Paperclip,
  Infinity as InfinityIcon,
} from 'lucide-react'
import { Avatar, Button, directIds } from './common'
import { Access, ModelTools, Menu } from './choices'
import { addFiles, Files } from './files'
import { Branches } from './branches'
import { DraftQuotes, wireQuotes } from './quotes'
import { drafts } from './drafts'
const ended = '团队执行已经结束，这段补充没有发出。要发给全体成员开始新一轮讨论，请再按一次发送'

// Changing the destination while composing carries only text and files.
// Opening a separate draft from the sidebar keeps each project's own draft.
export function moveNewDraft(from, to) {
  const pending = (item) => Boolean(item?.text || item?.files?.length)
  if (from === to || !pending(drafts.get(from))) return true
  if (pending(drafts.get(to))) return false
  drafts.set(to, drafts.get(from))
  drafts.delete(from)
  return true
}
const preferences = new Map()
// Keep permission choices tab-local. Never grant a second full-access turn.
export function rememberAccess(id, mode, member, generation) {
  if (!id || mode === 'danger-full-access') return
  if (member && ['read-only', 'workspace-write', 'sandbox', 'ask'].includes(mode))
    preferences.set(id, { member, mode, generation })
  else preferences.delete(id)
}
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
export function Dictation({ text, change, toast, disabled }) {
  const service = useRef()
  const [on, set] = useState(false)
  useEffect(
    () => () => {
      if (service.current) {
        service.current.onresult = null
        service.current.onerror = null
        service.current.abort()
      }
    },
    [],
  )
  if (!Recognition) return null
  function speak() {
    if (on) {
      service.current?.stop()
      return
    }
    try {
      const reader = (service.current = new Recognition())
      reader.lang = 'zh-CN'
      reader.onend = () => set(false)
      reader.onerror = (e) =>
        toast(
          e.error === 'not-allowed'
            ? '未获得麦克风权限，也可使用系统听写。'
            : '未能识别语音，请重试或使用系统听写。',
        )
      reader.onresult = (e) =>
        change(
          text +
            Array.from(e.results)
              .map((entry) => entry[0].transcript)
              .join(''),
        )
      reader.start()
      set(true)
    } catch {
      toast('当前环境不支持听写')
    }
  }
  return (
    <Button
      className="mic"
      title={on ? '停止听写' : '语音输入'}
      icon={on ? MicOff : Mic}
      disabled={disabled}
      onClick={speak}
    />
  )
}
function Elapsed({ at, name }) {
  const [now, set] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const sec = Math.max(0, Math.floor((now - at) / 1000))
  return (
    <div className="progress-line">
      <InfinityIcon size={17} />
      {name} 处理中
      <small>
        {sec >= 60 ? Math.floor(sec / 60) + ' 分 ' : ''}
        {sec % 60} 秒
      </small>
    </div>
  )
}
export function Composer({
  send,
  toast,
  controls,
  r,
  agent,
  draftKey,
  memoryOpen,
  a,
  project,
  data,
  tune,
  act,
  quotes = [],
  editQuote,
  updateQuotes,
  team,
  originalPending,
}) {
  const original = r?.continuation?.mode === 'original' && r.continuation.followable
  const sidecar = original && r.continuation.channel === 'sidecar'
  const initial = drafts.get(draftKey)
  const remembered = () => {
    const choice = preferences.get(r?.id)
    return choice && choice.member === a?.id && choice.generation === project?.generation ? choice.mode : ''
  }
  const [lead, setLead] = useState(''),
    [mode, setMode] = useState(null)
  const discuss = !!lead && r?.group && r.members.includes(lead)
  const [text, update] = useState(initial?.text || ''),
    [files, store] = useState(initial?.files || [])
  const [memory, showMemory] = useState(false)
  const [open, set] = useState(false),
    [busy, lock] = useState(false),
    [drag, over] = useState(false),
    [access, choose] = useState(remembered)
  useLayoutEffect(() => {
    choose(remembered())
  }, [project?.generation])
  const ref = useRef(),
    input = useRef(),
    reading = useRef(false)
  const meeting = r?.kind === 'meeting',
    replying = !sidecar && r?.active && (!meeting || r.group),
    // While a team works, a message is a note for the members still to come.
    noting = r?.group && r.work?.state === 'running',
    // Set while the draft was started as a note. If the team stops before it
    // is sent, the first press says so instead of opening a new round.
    noteDraft = useRef(!!initial?.note),
    restricted = tune?.client || original || a?.linkedChat || !!r?.members?.some((m) => agent(m).external) || a?.external
  React.useImperativeHandle(memoryOpen, () => (data.local && !restricted ? () => showMemory(true) : null), [
    data.local,
    restricted,
  ])
  const canImage =
    !team &&
    !meeting &&
    !restricted && ['codex', 'antigravity'].includes(a?.id) && (!project || data.local)
  const images = files.some((f) => f.type.startsWith('image/'))
  const change = (v) => {
    update(v)
    drafts.set(draftKey, { ...drafts.get(draftKey), text: v, ...(v.trim() ? {} : { note: undefined }) })
  }
  const save = (next) => {
    store(next)
    drafts.set(draftKey, { ...drafts.get(draftKey), files: next })
  }
  const add = async (list) => {
    if (restricted) {
      toast(original ? '请切换到独立续写后添加附件' : '外部中继暂不支持附件')
      return
    }
    if (!list?.length || busy || reading.current) return
    reading.current = true
    lock(true)
    try {
      save(await addFiles(list, files, canImage))
      ref.current?.focus()
    } catch (e) {
      toast(e.message)
    } finally {
      reading.current = false
      lock(false)
    }
  }
  useEffect(() => {
    const hasFiles = (ev) => Array.from(ev.dataTransfer?.types || []).includes('Files')
    const hover = (ev) => {
      if (!hasFiles(ev)) return
      ev.preventDefault()
      if (!document.querySelector('dialog[open]')) over(true)
    }
    const leave = (ev) => {
      if (!ev.relatedTarget) over(false)
    }
    const drop = (ev) => {
      if (!hasFiles(ev)) return
      ev.preventDefault()
      over(false)
      if (!document.querySelector('dialog[open]')) add(ev.dataTransfer.files)
    }
    window.addEventListener('dragover', hover)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', hover)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [busy, files, canImage, restricted, draftKey])
  useLayoutEffect(() => {
    const el = ref.current
    el.style.height = 'auto'
    el.style.height = Math.min(190, el.scrollHeight) + 'px'
  }, [text])
  const ready =
    !(team && team.members.length < 2) &&
    !(a?.id === 'claude-code' && a.disabled && !meeting) &&
    !(a?.linkedChat && (!data.local || r.active || r.queue.length || r.checkingDesktop)) &&
    !r?.continuation?.busy &&
    !(sidecar && (originalPending || r.active || r.queue.length)) &&
    (original ? !r.continuation.needsCode : !a?.historyOnly) &&
    (!!text.trim() || !!files.length || quotes.some((q) => q.comment))
  useEffect(() => {
    if (!text.trim()) noteDraft.current = false
    else if (noting && !noteDraft.current) {
      noteDraft.current = true
      drafts.set(draftKey, { ...drafts.get(draftKey), note: true })
    }
  }, [text, noting])
  useEffect(() => {
    if (!initial?.lost) return
    drafts.set(draftKey, { ...initial, lost: undefined })
    toast('已恢复没发出的草稿，之前的附件请重新添加')
  }, [])
  const submit = async () => {
    if (!ready || busy || (r?.group && replying && !noting)) return
    if (r?.group && !noting && noteDraft.current) {
      noteDraft.current = false
      return toast(ended)
    }
    if (tune?.client && files.length) return toast('客户端首条消息仅支持文字，请移除附件或切换到独立新建')
    if (original && files.length) return toast('请移除附件或切换到独立续写')
    if (images && !canImage) return toast('请切回支持图片的模型或移除图片')
    if (noting && files.length) return toast('团队执行中只能补充文字说明，请先移除附件')
    lock(true)
    try {
      const body =
        text.trim() ||
        (quotes.some((q) => q.comment)
          ? '请逐条回应引用中的评论。'
          : images
            ? '请分析所附图片和资料。'
            : '请阅读并概括附件内容。')
      await send(body, {
        quotes: wireQuotes(quotes),
        ...(r && !meeting ? { expectedMember: a.id } : {}),
        ...(discuss && !noting ? { discuss: true, lead } : {}),
        ...(noting ? { note: true } : {}),
        files: files.map(({ name, data }) => ({ name, data })),
        access,
        generation: project?.generation,
        confirmFull: access === 'danger-full-access',
      })
      update('')
      store([])
      drafts.delete(draftKey)
      setLead('')
      if (quotes.length) updateQuotes((old) => old.filter((q) => !quotes.includes(q)))
      set(false)
      if (access === 'danger-full-access') choose(remembered())
    } catch (e) {
      if (noting) noteDraft.current = false
      if (!e.shown) toast(e.message)
    } finally {
      lock(false)
      ref.current?.focus()
    }
  }
  const live = r?.liveUsage
  const value = r?.active ? live || null : r?.usage
  return (
    <div className="compose">
      {replying && !r.group && <Elapsed at={r.started || r.updated} name={a.name} />}
      <div className={'box' + (drag ? ' drop-active' : '')}>
        {drag && (
          <div className="drop-hint">
            <Paperclip size={18} />
            松开添加附件
          </div>
        )}
        <DraftQuotes
          quotes={quotes}
          edit={editQuote}
          remove={(q) => updateQuotes((old) => old.filter((item) => item !== q))}
          disabled={busy}
        />
        <Files files={files} remove={busy ? null : (id) => save(files.filter((f) => f.id !== id))} />
        <textarea
          aria-label="消息"
          ref={ref}
          placeholder={
            a?.linkedChat
              ? data.local ? '发送到 Gemini 当前对话…' : '请在 Mac 上继续对话'
              : sidecar
              ? originalPending ? '原会话正在回复，可先写草稿…' : '通过 Sidecar 发送文字和引用到原会话…'
              : original
              ? r.continuation.needsCode ? '请先启用 Claude Code，或选择独立续写' : '发送到原会话…'
              : team
              ? team.members.length < 2
                ? '先在上面选两位或更多成员'
                : team.discuss
                  ? '描述问题：大家先各答，再互评，最后由 ' + agent(team.lead || team.members[0]).name + ' 汇总分工'
                  : '发给 ' + team.members.length + ' 位成员，大家各自回答'
              : noting
                ? '补充说明：交给接下来的成员和验收，不打断正在执行的成员'
              : a?.historyOnly
                ? '请先在下方选择接续成员'
              : discuss
                ? '发给全体讨论，最后由 ' + agent(lead).name + ' 汇总'
                : r?.group
                  ? '发给全体成员，或输入 @ 点名'
                  : meeting
                    ? '参与讨论，输入 @ 点名成员'
                    : '输入消息…'
          }
          rows={r ? 1 : 2}
          value={text}
          readOnly={busy}
          onPaste={(ev) => {
            if (ev.clipboardData?.files?.length) {
              ev.preventDefault()
              add(ev.clipboardData.files)
            }
          }}
          onChange={(ev) => {
            change(ev.target.value)
            set(meeting && ev.target.value.endsWith('@'))
          }}
          onKeyDown={(ev) => {
            if (ev.key === 'Escape') set(false)
            if (!ev.nativeEvent.isComposing && ev.keyCode !== 229 && ev.key === 'Enter' && !ev.shiftKey) {
              ev.preventDefault()
              submit()
            }
          }}
        />
        <div className={'tools' + (meeting ? ' meeting-tools' : '')}>
          <div className="tools-left">
            {!restricted && (
              <>
                <input
                  className="file-input"
                  type="file"
                  ref={input}
                  multiple
                  aria-label="选择附件"
                  hidden
                  onChange={(ev) => {
                    const list = Array.from(ev.target.files)
                    ev.target.value = ''
                    add(list)
                  }}
                />
                <Button
                  className="add-files"
                  title="添加附件"
                  icon={Plus}
                  disabled={busy}
                  onClick={() => input.current.click()}
                />
                {data.local && (
                  <Button
                    className="memory-open"
                    title="本地记忆"
                    icon={BookOpen}
                    disabled={busy}
                    onClick={() => showMemory(true)}
                  />
                )}
                {memory && (
                  <MemorySheet
                    initial={project?.name || ''}
                    attach={async (file) => {
                      if (busy || reading.current) throw Error('请等待当前附件完成')
                      save(await addFiles([file], files, false))
                      ref.current?.focus()
                    }}
                    close={() => showMemory(false)}
                  />
                )}
              </>
            )}
            {team || tune?.client || original || a?.linkedChat ? null : meeting ? (
              <Button icon={AtSign} title="点名成员" onClick={() => set(!open)} />
            ) : (
              <Access
                a={a}
                project={project}
                local={data.local}
                images={images}
                value={r?.requestAccess || access}
                disabled={busy || !!r?.active}
                onChange={choose}
              />
            )}
          </div>
          {r?.group && !replying && (
            <>
              <Button
                className={'discussion-mode' + (discuss ? ' chosen' : '')}
                title="选择讨论方式"
                onClick={(e) => setMode(e.currentTarget)}
              >
                {discuss ? '讨论出方案' : '独立回答'}⌄
              </Button>
              {mode && (
                <Menu anchor={mode} label="讨论方式" close={() => setMode(null)}>
                  <Button
                    className="choice"
                    aria-pressed={!discuss}
                    onClick={() => {
                      setLead('')
                      setMode(null)
                    }}
                  >
                    独立回答
                  </Button>
                  <p>各自回答，或用 @ 点名。需要时可手动互评。</p>
                  <div className="cap">讨论出方案 · 选一位汇总</div>
                  <p>
                    本次全员先各答，再交叉互评，最后一人汇总建议与分工。最多 {r.members.length * 2 + 1}{' '}
                    次调用，不会执行任务。
                    {data.usageCaps?.group
                      ? '每次最多带约 ' + data.usageCaps.group.toLocaleString('en-US') + ' 个历史 token。'
                      : ''}
                  </p>
                  {r.members.map((id) => (
                    <Button
                      key={id}
                      className="choice"
                      aria-pressed={lead === id}
                      onClick={() => {
                        setLead(id)
                        setMode(null)
                      }}
                    >
                      <Avatar id={id} />由 {agent(id).name} 汇总
                    </Button>
                  ))}
                </Menu>
              )}
            </>
          )}
          {(!r?.group || !!r.active || !discuss) && controls}
          {a?.linkedChat && r && data.local && (
            <GeminiModel room={r} act={act} lock={lock} disabled={busy || !!r.active || !!r.queue.length} />
          )}
          {sidecar && <small className="cut model-name">Sidecar · 由客户端选择模型</small>}
          {!sidecar && !a?.linkedChat && !team && (!meeting || (r.group && data.local)) && (
            <ModelTools
              {...tune}
              native={original && r.continuation}
              context={
                !original && r && data.local && (r.group || a?.persona || a?.historyOnly || directIds.includes(a?.id))
                  ? { room: r, direct: !!(access || images || project), query: text.slice(-2400) }
                  : null
              }
              a={original && a.id === 'claude-history'
                ? tune.providers?.find((provider) => provider.id === 'claude-code') || a
                : a}
              disabled={!!r?.continuation?.busy || !!r?.active || !!r?.queue.length || busy}
              refresh={() => act('refresh')}
              u={value}
            />
          )}
          <div className="tools-end">
            {!replying && <Dictation {...{ text, change, toast, disabled: busy }} />}
            {replying && ((r.group && !(noting && ready)) || !ready) ? (
              <Button
                className="send stop"
                icon={Square}
                title={
                  r.group
                    ? '停止本轮'
                    : a.desktop
                      ? '停止等待，原窗口继续运行'
                      : '停止回复'
                }
                onClick={() => act('stop')}
              />
            ) : (
              <Button
                className="send"
                icon={ArrowUp}
                title={noting ? '发送补充说明' : '发送'}
                disabled={!ready || busy}
                onClick={submit}
              />
            )}
          </div>
        </div>
        {open && (
          <div className="mentions">
            {r.members.map((id) => (
              <Button
                key={id}
                onClick={() => {
                  change(text.replace(/@$/, '') + '@' + agent(id).name + ' ')
                  set(false)
                  ref.current.focus()
                }}
              >
                <Avatar id={id} />
                {agent(id).name}
              </Button>
            ))}
          </div>
        )}
      </div>
      {project?.id && data.local && <Branches key={project.id} {...{ project, toast }} />}
    </div>
  )
}
