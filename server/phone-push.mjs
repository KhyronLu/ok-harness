import { generateVAPIDKeys, sendNotification } from 'web-push'
import { check } from './store.mjs'

// Only known Web Push services. No generic callback URL, redirects, or message
// content are involved. The browser supplies its own opaque subscription.
export function subscription(value) {
  const endpoint = value?.endpoint
  const { auth, p256dh } = value?.keys || {}
  check(
    typeof endpoint === 'string' && endpoint.length < 3000 && /^https:\/\/[a-z0-9.-]+\//.test(endpoint),
    '无效推送地址',
  )
  const host = new URL(endpoint).hostname
  check(
    ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(host) ||
      /^[a-z0-9-]+\.notify\.windows\.com$/.test(host),
    '该浏览器的推送服务暂不支持',
  )
  check(
    typeof auth === 'string' &&
      /^[\w-]{22}$/.test(auth) &&
      typeof p256dh === 'string' &&
      /^[\w-]{87}$/.test(p256dh),
    '订阅密钥无效',
  )
  return { endpoint, keys: { auth, p256dh } }
}
export function pushKey(s) {
  return (s.get('mobile-vapid') || s.set('mobile-vapid', generateVAPIDKeys())).publicKey
}
export async function push(s, device, event) {
  await sendNotification(subscription(device.sub), JSON.stringify(event), {
    TTL: 3600,
    timeout: 12000,
    vapidDetails: { subject: 'https://' + device.host, ...s.get('mobile-vapid') },
  })
}
