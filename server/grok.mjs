import { spawn, execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { check, hash } from './store.mjs'
import { cleanEnv } from './local.mjs'

const errors = {
  missing: '未安装 Grok Bot',
  closed: '请先打开 Grok Bot 并选中要连接的 Bot',
  access: '请在系统设置的「隐私与安全性 → 辅助功能」允许启动服务的 OK Harness 或终端，然后重新检测',
  window: '请打开 Grok Bot 聊天窗口，保持一个可见窗口后重新检测',
  preview: 'Grok Bot 正在预览内容。返回聊天后可重新连接，已有对话会保留。',
  layout: '请在 Grok Bot 打开聊天并展开侧栏，然后重新检测',
  composer: '没有找到 Grok Bot 输入框，请先关闭弹窗或语音通话',
  ambiguous: '无法唯一识别这个 Bot，请展开列表并检查是否重名',
  switched: '所选 Bot 已改变，请切回本次对话对应的 Bot',
  busy: 'Bot 正在处理其他消息，请稍后再试',
  draft: 'Grok Bot 里有草稿或附件，请先在原窗口处理',
  changed: '聊天窗口或消息已变化，请核对 Grok Bot 原窗口',
  write: '无法确认输入，请检查 Grok Bot 里的草稿',
  uncertain: '暂时无法确认是否已发出，请在 Grok Bot 检查',
  timeout: '还没有读到完整回复，请保持 Grok Bot 窗口可见',
  helper: '本机桥接工具未启动，请检查安装或 Xcode 命令行工具',
}
export const isDesktop = (id) => typeof id === 'string' && id.startsWith('grok-local:')
export const botId = (name) => 'grok-local:' + hash(name).slice(0, 24)
export function desktopAgent(bot) {
  return {
    id: botId(bot),
    name: 'Grok Bot · ' + bot,
    desktop: true,
    botName: bot,
    role: '消息会发到 Grok Bot 当前对话，发送时会显示它的窗口。',
  }
}
const native = fileURLToPath(new URL('../../MacOS/GrokBridge', import.meta.url))
const source = fileURLToPath(new URL('../mac/GrokBridge.swift', import.meta.url))
export async function bridge(request, signal, onPost = () => {}) {
  return runDesktopHelper(source, native, request, signal, onPost)
}
export async function runDesktopHelper(source, native, request, signal, onPost = () => {}) {
  if (process.platform !== 'darwin') return { error: 'missing' }
  const dev = existsSync(source)
  const proc = spawn(dev ? '/usr/bin/swift' : native, dev ? [source] : [], {
    env: cleanEnv(),
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(request.text ? 190000 : 14000)])
  const lines = createInterface({ input: proc.stdout })
  // A failed spawn closes stdout without an 'end' event. Close the reader
  // explicitly so a missing bridge doesn't block the whole member list.
  const cancel = () => {
    lines.close()
    proc.kill()
  }
  proc.once('error', () => lines.close())
  proc.stdin.on('error', () => {})
  timeout.addEventListener('abort', cancel, { once: true })
  try {
    timeout.throwIfAborted()
    proc.stdin.end(JSON.stringify(request))
    for await (const line of lines) {
      const data = JSON.parse(line)
      if (data.posting) onPost(data.before)
      else return data
    }
    return { error: 'helper' }
  } finally {
    timeout.removeEventListener('abort', cancel)
    cancel()
  }
}
export async function probeDesktop(action = 'probe', params = {}) {
  const data = await bridge({ action, ...params }, new AbortController().signal).catch(() => ({
    error: 'helper',
  }))
  if (data.error) return { code: data.error, message: errors[data.error] || errors.helper }
  return {
    ...data,
    code: 'ready',
    message: data.draft ? errors.draft : data.busy ? errors.busy : '已连接当前 Bot',
  }
}
export async function openDesktop(target) {
  check(['access', 'bot'].includes(target))
  await promisify(execFile)(
    '/usr/bin/open',
    target === 'access'
      ? ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility']
      : ['-b', 'com.anysphere.sand'],
    { timeout: 5000 },
  ).catch(() => check(false, errors.closed))
}

// The desktop window is a single input channel. Never run two writers, never
// press Send again if the previous press might have reached the application.
export function desktopChat(s, call = bridge) {
  let active = false
  return async (room, member, message, signal) => {
    check(!active, '另一个会话正在使用 Grok Bot，请稍后重试')
    check(member.botName && member.id === botId(member.botName), '请重新连接 Grok Bot')
    const key = 'grok-pending:' + room.id
    const pending = s.get(key)
    if (pending)
      check(
        pending.id === member.id && Array.isArray(pending.before),
        '上次发送状态不明，请核对原窗口后取消等待',
      )
    const text = pending?.text || message
    check(text?.trim() && Buffer.byteLength(text) <= 100000, 'Grok Bot 消息为空或过长')
    active = true
    try {
      if (!pending) s.set(key, { id: member.id, text, through: room.through })
      const result = await call(
        { action: pending ? 'read' : 'send', bot: member.botName, text, before: pending?.before },
        signal,
        (before) => {
          if (!signal.aborted) s.set(key, { id: member.id, text, before, through: room.through })
        },
      )
      signal.throwIfAborted()
      if (result.error) {
        if (!pending && !s.get(key)?.before && result.error !== 'helper') s.set(key, null)
        check(false, errors[result.error] || errors.helper, 409)
      }
      check(result.answer?.trim(), '还没有读到 Grok Bot 的回复')
      return result.answer
    } finally {
      active = false
    }
  }
}
