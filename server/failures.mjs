import { publicText } from './activity.mjs'

const messages = {
  limit: '额度已用完或请求过于频繁，请稍后重试，或换一位成员',
  access: '登录已失效或没有权限，请在「设置 → OAuth 登录」或官方客户端重新登录',
  context: '内容超出模型的上下文上限，请压缩历史或新开对话',
  timeout: '等待超时，成员太久没有回应，可以直接重试',
  network: '网络连接失败，请检查网络或代理后重试',
  service: '服务端繁忙或出错，请稍后重试',
  missing: '没有找到官方客户端，请确认已安装并能在终端运行',
  exited: '成员进程意外退出，请重试；反复出现时请更新官方客户端',
  model: '当前账号不能使用所选模型，请换一个模型',
  other: '成员没有完成回复，原因见「设置 → 失败记录」',
}
// Provider errors arrive as English sentences, JSON or enum names. The order
// matters: a quota error often also mentions the HTTP status or the account.
const kinds = [
  ['context', /context.?(?:window|length)|prompt is too long|too many tokens|maximum.{0,20}tokens/i],
  ['limit', /\b429\b|resource.?exhausted|rate.?limit|usage.?limit|quota|insufficient.?(?:balance|credit)|额度|限流/i],
  ['access', /\b40[13]\b|unauthori[sz]ed|unauthenticated|invalid.?grant|auth(?:entication|orization)?.{0,12}(?:required|failed|expired|invalid)|not (?:logged|signed) in|(?:log|sign).?in (?:again|required|to continue)|permission.?denied|登录|未授权/i],
  ['model', /model.{0,60}(?:not found|not supported|unavailable|does not exist|no access)|unknown model/i],
  ['timeout', /timed?.?out|timeout|deadline|超时/i],
  ['missing', /ENOENT|command not found|未检测到/],
  ['network', /network|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket|dns|proxy|connection|stream.?disconnected|网络/i],
  ['service', /\b5\d\d\b|unavailable|overloaded|internal.?(?:server)?.?error|繁忙/i],
]
const text = (value) => {
  if (value == null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}
// The provider's own words, for classifying and for the local record.
const reason = (err) =>
  [err?.code, err?.detail ? '' : err?.message, text(err?.data), text(err?.detail)]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 4000)

// Returns what to show. Errors raised by this app already say what to do;
// anything from a provider is explained by kind and never shown verbatim.
export function explain(err) {
  const raw = reason(err)
  if (err?.status && !err.detail) return { kind: err.kind || 'app', message: err.message, detail: raw }
  const kind = kinds.find(([, test]) => test.test(raw))?.[0] || err?.kind || 'other'
  return { kind, message: messages[kind], detail: raw }
}
const redact = (raw) =>
  publicText(raw.replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi, '[邮箱]').replace(/\s+/g, ' ')).slice(0, 400)

const key = 'failures'
const keep = 50
// A short local record without prompts, replies, paths or account details.
export function recordFailure(s, err, { member, model, phase, channel }) {
  const { kind, message, detail } = explain(err)
  s.set(key, [
    { at: Date.now(), member, model: model || '', phase, channel, kind, message, detail: redact(detail) },
    ...(s.get(key) || []),
  ].slice(0, keep))
  return message
}
// Trouble with the service itself. These run while something is already wrong,
// so they never throw.
function note(s, kind, message, detail) {
  try {
    s.set(key, [{ at: Date.now(), member: '', model: '', phase: 'service', kind, message, detail }, ...(s.get(key) || [])].slice(0, keep))
  } catch {}
}
export function noteCrash(s, err, fatal = true) {
  const detail = redact([err?.code, err?.message || String(err), /\n\s+at (.{1,160})/.exec(err?.stack || '')?.[1]].filter(Boolean).join(' · '))
  if (!fatal) return note(s, 'crash', '后台处理时出错，服务仍在运行', detail)
  try {
    s.set('last-crash', { at: Date.now(), detail })
  } catch {}
}
export function noteRestart(s) {
  const last = s.get('last-crash')
  note(s, 'crash', '后台服务意外退出，已自动恢复', last?.detail || '')
  if (last) s.set('last-crash', null)
}
export const failures = (s) => s.get(key) || []
export const clearFailures = (s) => s.set(key, null)

// Keep only the end of what a child process printed, in memory.
export function tail(stream, limit = 4096) {
  let end = ''
  stream?.setEncoding('utf8')
  stream?.on('data', (chunk) => {
    end = (end + chunk).slice(-limit)
  })
  stream?.on('error', () => {})
  return () => end.trim()
}
