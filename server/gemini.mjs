import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { check, line } from './store.mjs'
import { openDesktop, runDesktopHelper } from './grok.mjs'

export const geminiId = 'gemini-mac'
export const geminiAgent = { id: geminiId, name: 'Gemini', desktop: true, linkedChat: true }
const native = fileURLToPath(new URL('../../MacOS/GeminiBridge', import.meta.url))
const source = fileURLToPath(new URL('../mac/GeminiBridge.swift', import.meta.url))
const errors = {
  closed: '请先打开 Gemini，选中要接续的对话',
  chat: '请在 Gemini 中打开已有文字问答的对话，滚动到末尾并等待回答完成',
  input: '未找到唯一的 Gemini 输入框，请关闭搜索框或弹窗',
  mode: '请切回 Gemini 的普通或临时对话',
  disabled: 'Gemini 输入框暂不可用，请等待当前任务结束',
  busy: '请等待 Gemini 生成完毕，并确认已打开对话而非任务窗口',
  menu: '未识别 Gemini 模型菜单，请先关闭原窗口的弹层，再点选择模型',
  model: 'Gemini 当前模型与选择不一致，请重新选择并核对原窗口',
  title: '请打开一条已有标题的 Gemini 对话',
  reply: '尚未看到完整回答，请在 Gemini 滚动到最后一条回复',
  heading: '未找到与回答对应的提问，请确认最近一轮是文字问答',
  window: '请在 Gemini 中只保留一个可见的主窗口，并关闭弹窗',
  draft: 'Gemini 输入框有草稿或附件，已保留，请先处理',
  access: '请在系统设置的「隐私与安全性 → 辅助功能」允许 OK Harness 或启动服务的终端',
  target: 'Gemini 对话或最近一轮已变化，请在原窗口核对后重新连接',
  write: 'Gemini 未确认输入，未点击发送，请检查原窗口草稿',
  identity: '无法核实 Google Gemini 应用签名',
  helper: '无法启动本机 Gemini 连接，请检查安装',
}
const invoke = (...args) => runDesktopHelper(source, native, ...args)
const valid = (stamp) => typeof stamp === 'string' && /^[a-f0-9]{64}$/.test(stamp)
export function geminiDesktop(s, call = invoke) {
  let busy = false
  async function availability() {
    const result = await call({ action: 'availability' }, AbortSignal.timeout(8000)).catch(() => null)
    return ['running', 'closed', 'missing'].includes(result?.state) ? result.state : 'unknown'
  }
  async function connect(a) {
    check(!busy, 'Gemini 正在处理消息，请稍后再连接', 409)
    if (a.action === 'models') {
      const room = s.room(a.id)
      const link = s.get('gemini-link:' + a.id)
      check(link?.id === room.id && room.members[0] === geminiId && room.members.length === 1 &&
        !room.active && !room.queue.length && !s.get('gemini-pending:' + a.id), '请先完成上一轮问答', 409)
      const choice = a.choice === undefined ? undefined : line(a.choice, 140)
      busy = true
      try {
        const result = await call({ action: 'models', title: link.title, temporary: link.temporary,
          anchor: link.anchor, choice }, AbortSignal.timeout(14000))
        check(!result.error && Array.isArray(result.options) && (!choice || result.options.includes(choice)),
          errors[result.error] || errors.menu, 409)
        const model = line(result.model, 60)
        const current = s.room(a.id)
        check(!current.active && !current.queue.length && s.get('gemini-link:' + a.id)?.anchor === link.anchor,
          errors.target, 409)
        current.models[geminiId] = model
        s.save(current)
        return { model, options: result.options }
      } finally { busy = false }
    }
    if (a.action === 'access') {
      await openDesktop('access')
      return {}
    }
    if (a.action === 'open') {
      await promisify(execFile)('/usr/bin/open', ['-b', 'com.google.GeminiMacOS'], { timeout: 6000 }).catch(
        () => check(false, '请先安装 Google Gemini Mac 客户端'),
      )
      return {}
    }
    check(['inspect', 'connect'].includes(a.action))
    const result = await call({ action: 'inspect' }, AbortSignal.timeout(15000))
    check(!result.error && valid(result.anchor), errors[result.error] || errors.chat, 409)
    const title = line(result.title),
      anchor = result.anchor
    const temporary = result.temporary === true
    if (a.action === 'inspect') return { title, anchor, temporary }
    check(!busy && a.anchor === anchor && a.title === title && !!a.temporary === temporary, errors.target, 409)
    return s.tx(() => {
      const prev = s
        .list('gemini-link:')
        .find((l) => l?.title === title && l.anchor === anchor && !!l.temporary === temporary && s.get('room:' + l.id))
      const room = prev ? s.room(prev.id) : s.create({ kind: 'chat', topic: title, members: [geminiId] })
      const { id } = room
      if (result.model) {
        room.models[geminiId] = line(result.model, 60)
        s.save(room)
      }
      if (prev) return { id }
      s.set('gemini-link:' + id, { id, title, anchor, temporary })
      return { id }
    })
  }
  async function answer(room, text, signal) {
    const key = 'gemini-link:' + room.id,
      link = s.get(key)
    check(!busy, '另一个对话正在使用 Gemini', 409)
    check(room.kind === 'chat' && !room.project && link?.id === room.id && valid(link.anchor), errors.target)
    const receipt = 'gemini-pending:' + room.id,
      prev = s.get(receipt)
    const message = prev?.text || line(text, 24000)
    busy = true
    try {
      // Even a crashed helper can have pressed Send. Retries must only read.
      if (!prev) s.set(receipt, { through: room.through, text: message })
      let posting = false
      const result = await call(
        {
          action: prev ? 'read' : 'send',
          title: link.title,
          temporary: !!link.temporary,
          anchor: link.anchor,
          model: room.models[geminiId],
          text: message,
        },
        signal,
        () => {
          posting = true
        },
      )
      signal.throwIfAborted()
      if (result.error && !prev && !posting && result.error !== 'helper' && errors[result.error]) {
        s.set(receipt, null)
        check(false, errors[result.error], 409)
      }
      if (result.error === 'helper')
        check(false, errors.helper + '。请检查原窗口，读取回复不会重发消息。', 409)
      if (prev && result.error && errors[result.error]) check(false, errors[result.error], 409)
      check(
        !result.error && valid(result.anchor) && result.anchor !== link.anchor && result.answer?.trim(),
        '尚未确认 Gemini 的新回复，请保持原对话可见。读取回复不会重发消息。',
        409,
      )
      s.set(receipt, { through: prev?.through || room.through, text: message, next: result.anchor })
      return line(result.answer, 60000)
    } finally {
      busy = false
    }
  }
  return { connect, answer, availability }
}
