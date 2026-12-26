import { fileURLToPath } from 'node:url'
import { runDesktopHelper } from './grok.mjs'

// Ask the actual helpers. A development terminal and an installed app can
// have different grants. No client name, target, or user content is accepted.
export async function windowPermissions(run = runDesktopHelper) {
  const signal = AbortSignal.timeout(12000)
  const check = async (helper, field) => {
    const source = fileURLToPath(new URL('../mac/' + helper + '.swift', import.meta.url))
    const native = fileURLToPath(new URL('../../MacOS/' + helper, import.meta.url))
    try {
      const result = await run(source, native, { [field]: 'permissionStatus' }, signal)
      return typeof result?.trusted === 'boolean' ? result.trusted : null
    } catch {
      return null
    }
  }
  const [antigravity, gemini, grok] = await Promise.all([
    check('PhoneBridge', 'command'),
    check('GeminiBridge', 'action'),
    check('GrokBridge', 'action'),
  ])
  return { antigravity, gemini, grok }
}
