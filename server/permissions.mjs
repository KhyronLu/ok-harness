// Antigravity and DeepSeek ask before each write or command. What they send is
// turned into a card the user can judge in full; anything that cannot be shown
// in full, or that reaches outside the project, is refused without asking.
import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { check, uid } from './store.mjs'

const record = (v) => v && typeof v === 'object' && !Array.isArray(v)
const text = (v) => (typeof v === 'string' ? v : undefined)
const most = 100000
// DeepSeek names its tools instead of giving a kind.
export const toolKinds = {
  read: 'read', glob: 'search', grep: 'search', write: 'edit', edit: 'edit', bash: 'execute', pwsh: 'execute',
  web_search: 'search', web_fetch: 'fetch',
}
export const kindOf = (call) =>
  (!call?.kind || call.kind === 'other') && Object.hasOwn(toolKinds, call?.title || '')
    ? toolKinds[call.title]
    : call?.kind
const pathOf = (input) => text(input?.Path) ?? text(input?.file_path) ?? text(input?.path)

// Resolves links in the part of the path that exists, so a link inside the
// project cannot lead a write out of it. Git's own files stay off limits.
export function inProject(cwd, path) {
  try {
    const root = realpathSync(cwd)
    let there = resolve(root, path)
    const rest = []
    while (!existsSync(there) && dirname(there) !== there) {
      rest.unshift(basename(there))
      there = dirname(there)
    }
    const way = relative(root, join(realpathSync(there), ...rest))
    if (!way || way === '..' || way.startsWith('..' + sep) || isAbsolute(way)) return
    return way.split(sep).some((part) => part.toLowerCase() === '.git') ? undefined : way
  } catch {}
}
// Characters that hide or reorder text are spelled out.
const visible = (v) =>
  v
    .replace(/\r\n/g, '\n')
    .replace(
      /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
      (c) => '\\u{' + c.codePointAt(0).toString(16) + '}',
    )
const lines = (mark, v) =>
  v === ''
    ? []
    : visible(v)
        .replace(/\n$/, '')
        .split('\n')
        .map((l) => mark + l)
// Said by the member about itself. Shown as its reason, never as the action.
const remarks = ['justification', 'description', 'toolSummary', 'toolAction']

// `call` is the permission request merged with the tool call it is about.
export function describeCall(cwd, call) {
  const refuse = (why) => ({ refused: why })
  const input = call?.rawInput
  if (!record(input) || !Object.keys(input).length) return refuse('没有说明要做什么')
  const kind = kindOf(call)
  const shown = new Set(remarks)
  const wider = input.sandbox_permissions
  if (wider != null && !['workspace-write', 'danger-full-access'].includes(wider)) return refuse('申请了未知的权限')
  shown.add('sandbox_permissions')
  const changing = ['edit', 'delete', 'move'].includes(kind)
  if (changing) {
    const paths = [pathOf(input), ...(call.locations || []).map((l) => l?.path)].filter((p) => p != null)
    if (!paths.length || !paths.every((p) => text(p) && inProject(cwd, p))) return refuse('要改的文件不在项目文件夹里')
    if (wider === 'danger-full-access') return refuse('要在项目沙箱之外改文件')
  }
  let title, files, body
  if (kind === 'edit') {
    let edits = (call.content || []).filter((c) => c?.type === 'diff')
    const path = pathOf(input)
    if (!edits.length) {
      const next = text(input.content) ?? text(input.new_string)
      if (path && next != null) edits = [{ path, oldText: text(input.old_string), newText: next }]
    }
    files = []
    for (const e of edits) {
      const way = text(e.path) && inProject(cwd, e.path)
      if (!way || typeof e.newText !== 'string' || (e.oldText != null && typeof e.oldText !== 'string'))
        return refuse('改动内容不完整')
      const there = existsSync(resolve(cwd, e.path))
      files.push({
        path: visible(way),
        action: there ? 'update' : 'add',
        whole: there && e.oldText == null,
        diff: [...lines('-', e.oldText ?? ''), ...lines('+', e.newText)].join('\n'),
      })
    }
    if (!files.length) return refuse('没有说明要改成什么')
    // What the diffs already show does not need repeating.
    for (const [key, v] of Object.entries(input))
      if (edits.some((e) => v === e.newText || v === e.oldText) ||
          (v === path && edits.every((e) => resolve(cwd, e.path) === resolve(cwd, v)))) shown.add(key)
    title = '允许修改文件？'
  } else if (kind === 'execute') {
    const key = ['CommandLine', 'command'].find((k) => text(input[k])?.trim())
    if (!key) return refuse('没有说明要运行的命令')
    body = visible(input[key])
    shown.add(key).add('WaitMsBeforeAsync')
    if (input.BypassSandbox === true) shown.add('BypassSandbox')
    // Worth showing only when the command runs somewhere else.
    for (const at of ['Cwd', 'workdir'])
      if (text(input[at]) && resolve(cwd, input[at]) === resolve(cwd)) shown.add(at)
    title = '允许运行命令？'
  } else title = '允许「' + visible(text(call.title) || '这项操作').slice(0, 80) + '」？'
  const rest = Object.fromEntries(Object.entries(input).filter(([key]) => !shown.has(key)))
  const detail = [body, Object.keys(rest).length && visible(JSON.stringify(rest, null, 2))].filter(Boolean).join('\n\n')
  const reason = remarks.map((key) => text(input[key])).find((v) => v?.trim())
  const request = {
    title,
    detail,
    files,
    reason: reason && visible(reason).slice(0, 600),
    ...(wider === 'danger-full-access' || input.BypassSandbox === true
      ? { warning: '这一步会离开沙箱：可以联网，也能改动项目以外的文件。改动项目以外的内容无法撤销。' }
      : {}),
    directory: cwd,
  }
  return JSON.stringify(request).length > most ? refuse('内容太长，无法完整显示') : request
}

// One list per conversation, answered in order. Each entry has a random,
// one-shot key, so an answer can never reach a different request.
export function permissionQueue(changed = () => {}, timeout = 5 * 60 * 1000) {
  const waiting = new Map()
  const current = (id) => waiting.get(id)?.[0]?.view
  return {
    current,
    ask(id, request, signal) {
      const list = waiting.get(id) || []
      if (signal.aborted) return Promise.resolve('cancelled')
      if (list.length >= 16) return Promise.resolve('deny')
      return new Promise((resolve) => {
        const entry = { view: { ...request, key: uid() }, finish }
        const cancel = () => finish('cancelled')
        const timer = setTimeout(() => finish('deny'), timeout)
        timer.unref()
        function finish(result) {
          const at = list.indexOf(entry)
          if (at < 0) return
          list.splice(at, 1)
          if (!list.length) waiting.delete(id)
          clearTimeout(timer)
          signal.removeEventListener('abort', cancel)
          resolve(result)
          changed(id, false)
        }
        signal.addEventListener('abort', cancel, { once: true })
        list.push(entry)
        waiting.set(id, list)
        changed(id, list.length === 1)
      })
    },
    decide({ id, key, allow }) {
      const first = waiting.get(id)?.[0]
      check(first && first.view.key === key && typeof allow === 'boolean', '审批已失效，请查看当前请求', 409)
      first.finish(allow ? 'allow' : 'deny')
      return { ok: true }
    },
  }
}
