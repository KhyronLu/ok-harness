import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  appendFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localMemory } from '../server/memory.mjs'

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'okh-mem-'))
  const root = join(home, 'notes'),
    config = join(home, '.basic-memory', 'config.json')
  const path = 'landing.md',
    file = join(root, path)
  mkdirSync(root)
  mkdirSync(join(home, '.basic-memory'))
  function point(mode) {
    writeFileSync(
      config,
      JSON.stringify({ default_project: 'demo', projects: { demo: { mode, path: root } } }),
    )
  }
  point('local')
  writeFileSync(file, 'First version')
  symlinkSync(config, join(root, 'link.md'))
  const calls = []
  const memory = localMemory({
    home,
    open: async () => ({
      close: async () => {},
      run: async (op, args) => {
        calls.push([op, args])
        switch (op) {
          case 'read_note':
            return {
              file_path: args.identifier === 'workspace-memory' ? path : args.identifier,
              title: 'Home',
              content: readFileSync(
                join(root, args.identifier === 'workspace-memory' ? path : args.identifier),
                'utf8',
              ),
            }
          case 'search_notes':
            return {
              results: [path, path, '../escape.md', 'a.js', 'link.md'].map((file_path) => ({
                title: file_path,
                file_path,
              })),
            }
          case 'edit_note': {
            assert.equal(args.operation, 'append')
            setTimeout(() => appendFileSync(join(root, args.identifier), args.content), 30)
            return {}
          }
          case 'write_note': {
            assert.equal(args.overwrite, false)
            const file_path = join(args.directory, args.title + '.md')
            mkdirSync(join(root, args.directory), { recursive: true })
            writeFileSync(join(root, file_path), args.content, { flag: 'wx' })
            return { file_path }
          }
          default:
            throw Error()
        }
      },
    }),
  })
  t.after(async () => {
    await memory.close()
    rmSync(home, { recursive: true, force: true })
  })
  return {
    call: (action, args = {}, session = 'a') => memory.call({ action, ...args }, session),
    calls,
    point,
    file,
  }
}
test('memory MCP only opens local projects, uses paired handles and rejects links and unsupported verbs', async (t) => {
  const { call, calls, point } = setup(t)
  point('cloud')
  await assert.rejects(call('search'))
  assert.equal(calls.length, 0)
  point('local')
  const results = await call('search', { query: 'demo' })
  assert.equal(results.items.length, 2)
  await assert.rejects(call('read', { note: results.items[1].id }))
  await assert.rejects(call('read', { note: results.items[0].id }, 'b'))
  await assert.rejects(call('read', { note: 'landing.md' }))
  await assert.rejects(call('delete_note'))
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['search_notes'],
  )
  assert.equal(calls[0][1].search_type, 'text')
})
test('memory checks a fresh revision before an explicit append, verifies writes and refuses replay', async (t) => {
  const { call, calls, file } = setup(t)
  const { items, project } = await call('search')
  const note = items[0].id
  const { text, revision } = await call('read', { note })
  assert.equal(text, 'First version')
  const edit = { note, project, revision, body: 'Conclusion' }
  await assert.rejects(call('append', edit))
  edit.confirm = true
  await assert.rejects(call('append', { ...edit, project: 'other' }))
  appendFileSync(file, '\nExternal change')
  await assert.rejects(call('append', edit), /已更新/)
  edit.revision = (await call('read', { note })).revision
  const saved = await call('append', edit)
  assert.equal(saved.saved, true)
  await assert.rejects(call('append', edit))
  assert.equal(calls.filter(([name]) => name === 'edit_note').length, 1)
  assert.match(readFileSync(file, 'utf8'), /^First version\nExternal change[\s\S]*Conclusion/)
  await assert.rejects(call('create', { ...edit, title: '../unsafe' }))
  assert.equal((await call('create', { ...edit, title: '新结论' })).path, 'ok-harness/新结论.md')
})
