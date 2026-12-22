import { claudeCode, codeId } from './claude-code.mjs'
import { randomUUID } from 'node:crypto'
import { configValues, discardSession, modelOption, openAcp, thoughtOption } from './acp.mjs'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check } from './store.mjs'
import { bin, cleanEnv } from './runtime.mjs'
import { codexChat } from './codex.mjs'
export { bin, cleanEnv }
export const workBuddyModel = (id) =>
  /workbuddy\/(hy4|glm-|kimi-|minimax-|deepseek-|step-|mimo-|space-bunny)/i.test(id)
// ACP agents often spend several minutes reading a project before replying.
// Keep the caller's abort signal authoritative while allowing a longer single turn.
export const ACP_TIMEOUT_MS = 10 * 60 * 1000
// A terminating Windows CLI may still hold its working directory briefly.
const cleanup = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
function effortInfo(config) {
  const option = thoughtOption(config)
  return {
    efforts: configValues(option)
      .filter((v) => v.value)
      .map((v) => ({ value: v.value, label: v.name || v.value })),
    defaultEffort: option?.currentValue,
  }
}
export function imageFiles(folder, images) {
  return images.map((f) => {
    const path = join(folder, 'image-' + randomUUID() + '.' + f.type.split('/')[1])
    writeFileSync(path, Buffer.from(f.data, 'base64'), { mode: 0o600, flag: 'wx' })
    return path
  })
}
async function listModels(id, link) {
  const opt = modelOption(link.config())
  const items = configValues(opt).filter((m) => !/claude|anthropic|workbuddy\/auto/i.test(m.value + m.name))
  const entries = []
  for (const m of items) {
    const current = m.value === opt.currentValue
    let detail = current ? effortInfo(link.config()) : {}
    // Ask this temporary, unprompted session about those specific models.
    if (
      !current &&
      (m.value.includes('deepseek-account') || workBuddyModel(m.value) || id === 'antigravity')
    ) {
      try {
        const config = await link.set(opt.id, m.value)
        if (config?.some((o) => o.id === opt.id && o.currentValue === m.value)) detail = effortInfo(config)
      } catch {}
    }
    entries.push({ id: m.value, label: m.name, isDefault: current, ...detail })
  }
  return entries
}
export async function answer(
  id,
  prompt,
  model,
  signal,
  delta = () => {},
  listOnly = false,
  effort = '',
  options = {},
) {
  if (id === codeId) {
    signal.throwIfAborted()
    return claudeCode({ prompt, model, signal, delta, effort, options })
  }
  check(['codex', 'antigravity', 'dsh'].includes(id) && !/claude|anthropic/i.test(model), '运行成员未启用')
  signal.throwIfAborted()
  const { images = [], meter } = options
  const temp = mkdtempSync(join(tmpdir(), 'okh-')),
    cwd = options.cwd || temp
  if (id === 'codex') {
    try {
      return await codexChat({
        cwd,
        prompt,
        model,
        signal,
        delta,
        effort,
        images: imageFiles(temp, images),
        sandbox: options.sandbox,
        meter,
      })
    } finally {
      await cleanup(temp)
    }
  }
  let link
  const limit = AbortSignal.any([signal, AbortSignal.timeout(ACP_TIMEOUT_MS)])
  const stopped = new Promise((_, reject) => {
    limit.addEventListener('abort', () => reject(new Error('已停止或响应超时')), { once: true })
  })
  stopped.catch(() => {})
  try {
    link = await Promise.race([openAcp(id, { cwd, signal: limit }), stopped])
    return await Promise.race([
      listOnly ? listModels(id, link) : link.prompt({ text: prompt, images, model, effort, delta, meter, once: true }),
      stopped,
    ])
  } finally {
    // The next caller never waits for the CLI to exit or for its cleanup.
    const done = link?.close()
    if (link) void done.then(() => discardSession(id, link.id))
    await cleanup(temp)
  }
}
