import { check } from './store.mjs'

export const caps = [0, 4000, 8000, 12000, 24000, 48000]
export function preferences(s) {
  return { chat: 0, group: 12000, ...s.get('usage-settings') }
}
export function setPreferences(s, { chat, group }) {
  check(caps.includes(chat) && caps.includes(group), '无效的历史用量设置')
  return s.set('usage-settings', { chat, group })
}
