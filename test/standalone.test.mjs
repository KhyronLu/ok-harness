import test from 'node:test'
import assert from 'node:assert/strict'
import { inventory, disableOrca } from '../server/orca.mjs'

test('no installed clients: no startup probes to missing executables', async () => {
  const probes = []
  const probe = async (id) => {
    probes.push(id)
    return []
  }
  const view = await inventory({ has: () => false, callNative: probe, discover: probe, listCodex: probe })
  assert.deepEqual(probes, [])
  assert.equal(view.online, false)
  assert.equal(view.orcaInstalled, false)
  assert(view.agents.every((a) => a.disabled && !a.native && a.models.length === 0))
  assert.deepEqual(view.projects, [])
})
test('no Orca and explicit opt-out give the same direct models without any native calls', async (t) => {
  let calls = 0
  const config = {
    has: (id) => id !== 'orca',
    callNative: async () => {
      calls++
      return null
    },
    listCodex: async () => [{ id: 'c', label: 'Codex model' }],
    discover: async (id) =>
      id === 'antigravity'
        ? [{ id: 'a', label: 'AG model' }]
        : [
            { id: 'deepseek-account/one', label: 'One' },
            { id: 'workbuddy/hy4flash-free', label: 'Two' },
          ],
  }
  const missing = await inventory(config)
  disableOrca(true)
  t.after(() => disableOrca(false))
  const off = await inventory({ ...config, has: () => true })
  assert.equal(missing.orcaInstalled, false)
  assert.equal(off.orcaInstalled, true)
  assert.equal(calls, 0)
  assert.deepEqual(missing.agents, off.agents)
  assert.deepEqual(
    off.agents.map((a) => a.id),
    ['codex', 'antigravity', 'dsh', 'workbuddy'],
  )
  assert(off.agents.every((a) => a.models.length === 1 && a.installed && !a.disabled && !a.native))
})

test('identified desktop clients never run provider CLIs for model discovery', async () => {
  const calls = []
  const providers = ['codex', 'antigravity']
  const view = await inventory({
    has: (id) => providers.includes(id),
    desktopClients: providers,
    listCodex: async () => calls.push('codex'),
    discover: async (id) => calls.push(id),
  })
  assert.deepEqual(calls, [])
  for (const id of providers) assert.equal(view.agents.find((a) => a.id === id).models.length, 0)
})
