import { bridge } from './grok.mjs'
import { check } from './store.mjs'

const names = new Map([
  ['antigravity', 'Antigravity'],
  ['gemini', 'Gemini'],
  ['grok', 'Grok Bot'],
])

// The official link builder accepts an agent link, not a shared Bot template.
// Only pass the extracted ID to the helper. Never forward a caller's URL.
function botId(value) {
  const input = value.trim()
  if (!input) return ''
  const id =
    /^https:\/\/(?:www\.)?x\.ai\/bot\/agent\/([\w-]+)\/?$/i.exec(input)?.[1] ??
    /^grokbot:\/\/app\/v1\/(?:agent|prompt)\?id=([\w-]+)$/.exec(input)?.[1] ??
    input
  check(/^[\w-]{1,128}$/.test(id), '请填写 Grok Bot 的 ID 或 Bot 分享链接')
  return id
}

export async function openTransfer(input, call = bridge) {
  const { client, body = '', bot = '' } = input ?? {}
  const name = names.get(client)
  check(name && typeof body === 'string' && typeof bot === 'string')
  check(client === 'grok' || (!body && !bot), '只有 Grok Bot 支持打开草稿')
  const request = { action: 'openTransfer', client }
  if (body) {
    const id = botId(bot)
    check(body.length <= 1000, 'Grok Bot 草稿最多 1000 个字符，请复制全文后手动粘贴')
    check(body.trim() && body.isWellFormed(), '请输入有效的 Grok Bot 草稿')
    check(!/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(body), 'Grok Bot 草稿仅支持单行文字，请复制全文后手动粘贴')
    // Match the encoded app URL limit in https://docs.grok.com/grok-bot/deep-links.
    const prefix = 'grokbot://app/v1/prompt?' + (id ? 'id=' + id + '&' : '') + 'text='
    check(
      prefix.length + encodeURIComponent(body).length <= 2048,
      'Grok Bot 草稿链接过长，请复制全文后手动粘贴',
    )
    request.body = body
    request.bot = id
  }

  // The bridge writes JSON to stdin and never includes the draft in argv.
  let result
  try {
    result = await call(request, AbortSignal.timeout(14000))
  } catch {
    // A helper error can contain local paths or the draft. Only report known statuses.
  }
  check(result?.error !== 'missing', '未安装 ' + name, 409)
  check(result?.error !== 'identity', '无法验证 ' + name + ' 的应用签名', 409)
  check(!result?.error && result?.opened === true && result.draft === !!body, '无法打开 ' + name, 409)
  return { opened: true, draft: !!body }
}
