import test from 'node:test'
import assert from 'node:assert/strict'
import { inventory } from '../server/inventory.mjs'

test('no installed clients: no startup probes to missing executables', async () => {
  const probes = []
  const probe = async (id) => {
    probes.push(id)
    return []
  }
  const view = await inventory({ has: () => false, discover: probe, listCodex: probe })
  assert.deepEqual(probes, [])
  assert(view.agents.every((a) => a.disabled && !a.installed && a.models.length === 0))
})
test('direct discovery lists each installed provider and its models', async () => {
  const config = {
    has: () => true,
    listCodex: async () => [{ id: 'c', label: 'Codex model' }],
    discover: async (id) =>
      id === 'antigravity'
        ? [{ id: 'a', label: 'AG model' }]
        : [
            { id: 'deepseek-account/one', label: 'One' },
            { id: 'workbuddy/hy4flash-free', label: 'Two' },
          ],
  }
  const off = await inventory(config)
  assert.deepEqual(
    off.agents.map((a) => a.id),
    ['codex', 'antigravity', 'dsh', 'workbuddy'],
  )
  assert(off.agents.every((a) => a.models.length === 1 && a.installed && !a.disabled))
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
