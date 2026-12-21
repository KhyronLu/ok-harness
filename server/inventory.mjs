import { installed } from './runtime.mjs'
import { answer, workBuddyModel } from './local.mjs'
import { codexModels } from './codex-history.mjs'
export const base = ['codex', 'antigravity', 'dsh']
export async function inventory({
  has = installed,
  discover = answer,
  listCodex = codexModels,
  desktopClients = [],
} = {}) {
  const tools = new Set(base.filter((id) => has(id)))
  const direct = tools.has('dsh')
    ? discover('dsh', '', null, AbortSignal.timeout(18000), undefined, true).catch(() => [])
    : []
  const [directModels, codex, antigravity] = await Promise.all([
    direct,
    desktopClients.includes('codex') || !tools.has('codex') ? null : listCodex().catch(() => []),
    desktopClients.includes('antigravity') || !tools.has('antigravity')
      ? null
      : discover('antigravity', '', null, AbortSignal.timeout(15000), undefined, true).catch(() => []),
  ])
  const models = [codex, antigravity, directModels]
  const agents = base.map((id, i) => {
    const choices = (models[i] || [])
      .filter((m) => !/claude|anthropic|workbuddy\/auto/i.test(m.id + m.label))
      .map((m) => ({
        id: m.id,
        label: m.label,
        efforts: (m.efforts || [])
          .filter((o) => o.value && o.value !== 'default')
          .map((o) => ({ value: o.value, label: o.label })),
        defaultEffort: m.defaultEffort || m.declaredDefaultEffort || '',
      }))
    const preferred =
      id === 'dsh'
        ? choices.find((m) => m.id.includes('deepseek-account'))
        : choices.find((m) => m.id === models[i].find((o) => o.isDefault)?.id)
    return {
      id,
      name: ['Codex', 'Antigravity', 'DeepSeek'][i],
      models: choices,
      model: preferred?.id || choices[0]?.id || '',
      disabled: !tools.has(id),
      installed: tools.has(id),
    }
  })
  const deep = agents.find((a) => a.id === 'dsh')
  const wb = deep.models.filter((m) => workBuddyModel(m.id))
  if (wb.length)
    agents.push({
      id: 'workbuddy',
      provider: 'dsh',
      name: 'WorkBuddy',
      models: wb,
      model: wb.find((m) => m.id.includes('hy4flash-free'))?.id || wb[0].id,
      disabled: deep.disabled,
      installed: deep.installed,
    })
  deep.models = deep.models.filter((m) => !m.id.includes('workbuddy/') && !m.id.includes('magpie-responses'))
  if (!deep.models.some((m) => m.id === deep.model)) deep.model = deep.models[0]?.id || ''
  return { agents }
}
