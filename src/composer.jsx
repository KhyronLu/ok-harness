import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AtSign, ArrowUp, Square, Plus, Mic, MicOff, Paperclip, Infinity as InfinityIcon } from 'lucide-react'
import { Avatar, Button } from './common'
import { Access, ModelTools } from './choices'
import { addFiles, Files } from './files'

const drafts = new Map()
const preferences = new Map()
// Keep permission choices tab-local. Never grant a second full-access turn.
export function rememberAccess(id, mode) {
  if (!id || mode === 'danger-full-access') return
  if (['read-only', 'workspace-write', 'sandbox'].includes(mode)) preferences.set(id, mode)
  else preferences.delete(id)
}
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
function Dictation({ text, change, toast, disabled }) {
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
export function Composer({ send, toast, controls, r, agent, draftKey, a, project, data, tune, act }) {
  const initial = drafts.get(draftKey)
  const [text, update] = useState(initial?.text || ''),
    [files, store] = useState(initial?.files || [])
  const [open, set] = useState(false),
    [busy, lock] = useState(false),
    [drag, over] = useState(false),
    [access, choose] = useState(() => preferences.get(r?.id) || '')
  const ref = useRef(),
    input = useRef(),
    reading = useRef(false)
  const meeting = r?.kind === 'meeting',
    replying = r?.active && !meeting,
    restricted = !!r?.members?.some((m) => agent(m).external) || a?.external
  const canImage =
    !meeting && !restricted && ['codex', 'antigravity'].includes(a?.id) && (!project || data.local)
  const images = files.some((f) => f.type.startsWith('image/'))
  const change = (v) => {
    update(v)
    drafts.set(draftKey, { ...drafts.get(draftKey), text: v })
  }
  const save = (next) => {
    store(next)
    drafts.set(draftKey, { ...drafts.get(draftKey), files: next })
  }
  const add = async (list) => {
    if (restricted) {
      toast('外部中继暂不支持附件')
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
  const submit = async () => {
    if ((!text.trim() && !files.length) || busy) return
    if (images && !canImage) return toast('请切回支持图片的模型或移除图片')
    lock(true)
    try {
      const body = text.trim() || (images ? '请分析所附图片和资料。' : '请阅读并概括附件内容。')
      await send(body, {
        files: files.map(({ name, data }) => ({ name, data })),
        access,
        confirmFull: access === 'danger-full-access',
      })
      update('')
      store([])
      drafts.delete(draftKey)
      set(false)
      if (access === 'danger-full-access') choose(preferences.get(r?.id) || '')
    } catch (e) {
      toast(e.message)
    } finally {
      lock(false)
      ref.current?.focus()
    }
  }
  const live = r?.liveUsage
  const value = r?.active ? live || null : r?.usage
  return (
    <div className="compose">
      {replying && <Elapsed at={r.started || r.updated} name={a.name} />}
      <div className={'box' + (drag ? ' drop-active' : '')}>
        {drag && (
          <div className="drop-hint">
            <Paperclip size={18} />
            松开添加附件
          </div>
        )}
        <Files files={files} remove={busy ? null : (id) => save(files.filter((f) => f.id !== id))} />
        <textarea
          aria-label="消息"
          ref={ref}
          placeholder={meeting ? '参与讨论，输入 @ 点名成员' : '输入消息…'}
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
              </>
            )}
            {meeting ? (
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
          {controls}
          {!meeting && (
            <ModelTools
              {...tune}
              a={a}
              disabled={!!r?.active || r?.checkingOrca || busy}
              refresh={() => act('refresh')}
              u={value}
            />
          )}
          <div className="tools-end">
            {!replying && <Dictation {...{ text, change, toast, disabled: busy }} />}
            {replying && !text.trim() && !files.length ? (
              <Button
                className="send stop"
                icon={Square}
                title={(r.project && !r.requestAccess) || a.desktop ? '停止等待，原窗口继续运行' : '停止回复'}
                onClick={() => act('stop')}
              />
            ) : (
              <Button
                className="send"
                icon={ArrowUp}
                title="发送"
                disabled={(!text.trim() && !files.length) || busy}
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
    </div>
  )
}
