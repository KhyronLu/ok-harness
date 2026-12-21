import { windowsControl } from './windows-client.mjs'
import { windows } from './windows.mjs'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cleanEnv } from './runtime.mjs'
import { check, hash } from './store.mjs'
import { uniqueCodexFolder } from './codex-desktop.mjs'
import { presentMessage } from './imported.mjs'

const errors = {
  bridge: '未找到 Windows 窗口组件，请使用完整便携包，或先构建 Windows 桌面版。',
  newPage: '客户端尚未进入可验证的新对话，未输入文字。',
  project: '客户端当前项目与所选项目未匹配。请核对项目，未输入文字。',
  new: '未找到唯一的新对话按钮，请在客户端打开空白对话后重试',
  window: '请只保留一个目标客户端主窗口',
  active: '原端正在执行任务，请等当前轮次结束后再切换模型或推理强度。',
  selector: '找不到原窗口的模型选择器，请在客户端选好模型后点「跟随原端模型」。',
  picker: '原窗口模型菜单未展开，未发送。请关闭遮挡的弹层再试。',
  anchor: '已找到同名窗口，但未匹配到最近对话内容。请把原会话滚到末尾。',
  modelRow: '未能确认原窗口选中了指定模型。请在原端选择，再点「跟随原端模型」。',
  option: '原窗口的模型选项暂不可操作，未发送。请在原端查看模型菜单。',
  insert: '原窗口未接收文字，未点击发送。请在原窗口核对后手动输入。',
  focus: '原窗口输入焦点已变化，未点击发送。请检查原端是否留下了草稿。',
  inactive: '原客户端没有保持在前台，已停止切换模型。请关闭遮挡的窗口后再试。',
  partial: '原窗口回显文字与待发内容不符，已停止输入。请先核对原端草稿。',
  row: '未在原端菜单中找到唯一匹配的模型，请核对账号可用的模型。',
  strength: '原端未显示所选的推理强度，请在原窗口确认后点「跟随原端模型」。',
  identity: '未能确认原客户端的签名，已停止操作。',
  model: '原窗口未确认所选模型或推理强度，未发送。请在原端核对模型或选择跟随原端模型。',
  access: windows ? '请解锁 Windows，并让 Harness 和客户端在同一用户的普通权限下运行。' : '原窗口控制需要辅助功能权限。请允许当前安装的 OK Harness，再检查原窗口。',
  closed: '请先在本机打开相应的原客户端。',
  wrong: '未匹配到目标对话。请在原客户端打开同一会话，滚到最近一轮后再检查。',
  composer: '无法在输入框附近核对原窗口操作按钮，请在原客户端打开对话并收起侧栏。',
  editor: '找不到唯一的原会话输入框，请检查弹窗和客户端版本。',
  idle: '原窗口没有可用的停止按钮，请查看原任务状态。',
  draft: '原窗口输入框有内容，已保留。请在原客户端核对后再检查。',
  attachment: '原窗口有待发送的附件。请在原客户端处理后再检查。',
  unreadable: '暂时读不到原窗口输入框。请在原客户端点一下输入框，再检查原窗口。',
  empty: '原窗口没有接收文字，未点击发送。请在原端输入，或选择独立续写。',
  write: '未点击发送，请检查原窗口中的草稿。',
  uncertain: '没有收到原窗口的确认。请核对进度，避免重复发送。',
  unconfirmed: '原窗口仍显示刚才的文字，请核对是否发出。再次点击会先检查回执，不会自动重发。',
}
const source = fileURLToPath(new URL('../mac/PhoneBridge.swift', import.meta.url))
const exe = fileURLToPath(new URL('../../MacOS/PhoneBridge', import.meta.url))
export async function bridge(input) {
  check(windows || process.platform === 'darwin', '此系统暂不支持原窗口操作')
  check(windows || input.agent !== 'codex', '请连接 Codex 本地 App Server，未使用窗口控制', 409)
  const uniqueProjectName = input.command === 'new' && input.agent === 'codex' && !!input.folder &&
    uniqueCodexFolder(input.folder)
  const dev = existsSync(source)
  const result = windows ? await windowsControl({ ...input, uniqueProjectName }) : await new Promise((resolve) => {
    const p = spawn(dev ? '/usr/bin/swift' : exe, dev ? [source] : [], {
      env: cleanEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: input.command === 'new' || input.choice ? 30000 : 16000,
    })
    let out = ''
    p.stdout.on('data', (b) => (out += b))
    p.on('error', () => resolve('closed'))
    p.on('close', (code) => resolve(code === 0 ? out.trim() : 'uncertain'))
    p.stdin.on('error', () => {})
    p.stdin.end(JSON.stringify({ ...input, uniqueProjectName }))
  })
  if (!['ready', 'running', 'sent', 'queued', 'stopped', 'review'].includes(result)) {
    const windowCode = Object.hasOwn(errors, result) ? result : 'uncertain'
    const beforeSend = !['write', 'focus', 'partial', 'uncertain', 'unconfirmed'].includes(windowCode)
    throw Object.assign(Error(errors[windowCode]), {
      status: input.command === 'new' && beforeSend ? 422 : 409,
      windowCode,
    })
  }
  return result
}

// Identity evidence comes only from the local history reader. The caller
// never specifies app names, window titles, thread UUIDs or selectors.
export function target(s, r, snap) {
  const { source: agent, id } = r.origin
  const { title, app, uuid } = snap.native || {}
  if (agent === 'antigravity') {
    check(
      app === 'antigravity' && uuid && hash('agy:' + app + ':' + uuid) === id,
      '此记录不对应可操作的 Antigravity 桌面窗口',
      409,
    )
    if (!windows) return { agent, uuid, pending: snap.pending }
    // Some Windows clients do not expose the document URL through UIA.
    // Require a pair of visible, distinct user/assistant messages in that case.
    const recent = s.recent(r.id, 40).reverse()
    const anchors = ['me', agent].map((author) => {
      const last = recent.find((m) => m.author === author)
      if (!last) return
      const lines = presentMessage(r, last).body.split('\n').map((t) => t.trim()).filter((t) => t.length && t.length <= 1500)
      return lines.find((t) => t.length >= 12) || lines[0]
    }).filter(Boolean)
    // If the client hides its URL, never use ambiguous text to select one
    // of two known conversations that share the same messages.
    const ambiguous = anchors.length === 2 && s.rooms().some((other) =>
      other.origin?.source === agent && other.origin.id !== id && other.origin.client !== 'cli' &&
      anchors.every((a) => s.recent(other.id, 40).some((m) => m.body.includes(a))),
    )
    return { agent, uuid, anchors: ambiguous ? [] : anchors, pending: snap.pending }
  }
  const questions = s
    .recent(r.id, 40)
    .filter((m) => m.author === 'me')
    .reverse()
    .map((m) => presentMessage(r, m).body.trim())
  const anchors = []
  for (const q of questions) {
    const line = q
      .split('\n')
      .map((x) => x.trim())
      .find((x) => x.length >= 12 && x.length <= 1500)
    if (line) {
      anchors.push(line)
      break
    }
    if (q && q.length <= 1500 && !anchors.length) anchors.push(q)
  }
  // Only connector-originated rounds lack a user bubble. Require the exact
  // title and both distinct final responses to be present in the same window.
  if (!questions.length && snap.native?.appActions && snap.native?.client === 'vscode') {
    const last = s.recent(r.id, 2)
    const answers = last.map((m) => m.body.trim())
    if (new Set(answers).size === 2 && last.every((m) => m.author === 'codex') &&
        answers.every((a) => a.length >= 8 && a.length <= 1500 && !a.includes('\n')))
      anchors.push(...answers)
  }
  check(
    title && (anchors.some((t) => t.length >= 12) || (!questions.length && anchors.length === 2)),
    '没有足够的对话内容来识别原窗口，请先在原端检查。',
    409,
  )
  check(
    !s
      .rooms()
      .some((other) => other.origin?.id !== id && other.origin?.source === 'codex' && other.topic === title),
    '有同名 Codex 对话，无法安全选择窗口',
    409,
  )
  return { agent, title, anchors, pending: snap.pending }
}
