import pkg from '../package.json' with { type: 'json' }
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { windows, windowsCommand, windowsPath } from './windows.mjs'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { access, lstat, readFile, realpath, stat } from 'node:fs/promises'
import { check, hash, line, uid } from './store.mjs'

// Run only the locally installed server, never a command from a project, a
// search result, or a browser. The API cannot select another project or tool.
async function current(home) {
  const config = join(home, '.basic-memory', 'config.json')
  const doc = await readFile(config, 'utf8')
    .then(JSON.parse)
    .catch(() => null)
  const name = doc?.default_project
  const project = doc?.projects?.[name]
  check(
    typeof name === 'string' &&
      /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,120}$/u.test(name) &&
      project?.mode === 'local' &&
      typeof project.path === 'string' &&
      isAbsolute(project.path) &&
      (!windows || windowsPath(project.path)) &&
      (!doc.database_backend || doc.database_backend === 'sqlite'),
    '请先在 Basic Memory 设置本机默认项目。此入口不连接云端项目。',
    409,
  )
  const root = await realpath(project.path).catch(() => null)
  check(root && (!windows || windowsPath(root)) && (await stat(root)).isDirectory(), '找不到本机记忆目录', 409)
  return { name, root }
}
async function binary(home) {
  if (windows) {
    const found = windowsCommand('basic-memory', { home })
    check(found, '未检测到 Basic Memory。请先在本机安装 CLI。', 409)
    return found[0]
  }
  let command
  for (const file of [
    join(home, '.local/bin/basic-memory'),
    '/opt/homebrew/bin/basic-memory',
    '/usr/local/bin/basic-memory',
  ]) {
    if (
      await access(file, 1).then(
        () => true,
        () => false,
      )
    ) {
      command = file
      break
    }
  }
  check(command, '未检测到 Basic Memory。请先在本机安装 CLI。', 409)
  return command
}
export async function memoryInstalled(home = homedir()) {
  try {
    await binary(home)
    await current(home)
    return true
  } catch {
    return false
  }
}
async function connect(home, project) {
  const command = await binary(home)
  const client = new Client({ name: 'ok-harness', version: pkg.version })
  const transport = new StdioClientTransport({
    command,
    args: ['mcp', '--project', project.name],
    cwd: home,
    stderr: 'ignore',
    env: {
      HOME: home,
      ...(windows ? { USERPROFILE: home, PYTHONUTF8: '1' } : {}),
      BASIC_MEMORY_MCP_PROJECT: project.name,
      BASIC_MEMORY_LOGFIRE_ENABLED: 'false',
      BASIC_MEMORY_AUTO_UPDATE: 'false',
      BASIC_MEMORY_SEMANTIC_SEARCH_ENABLED: 'false',
      BASIC_MEMORY_RERANKER_ENABLED: 'false',
    },
  })
  try {
    await client.connect(transport, { timeout: 20000 })
    return {
      close: () => client.close(),
      async run(name, args) {
        const response = await client.callTool(
          { name, arguments: { ...args, project: project.name, output_format: 'json' } },
          undefined,
          { timeout: 20000 },
        )
        if (response.isError) throw Error('memory tool failed')
        const value = response.structuredContent?.result ?? response.structuredContent
        if (value && typeof value === 'object') return value
        return JSON.parse(response.content?.[0]?.text || '{}')
      },
    }
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
}
const safePath = (p) =>
  typeof p === 'string' &&
  p.length <= 640 &&
  p.endsWith('.md') &&
  !isAbsolute(p) &&
  !/[\\:\x00-\x1f]/.test(p) &&
  p.split('/').every((part) => part && !part.startsWith('.'))
async function version(root, path) {
  check(safePath(path), '请选择有效的笔记')
  const file = join(root, path)
  if (windows) check(windowsPath(file), '请选择有效的笔记')
  const meta = await stat(file).catch(() => null)
  check(
    meta?.isFile() &&
      meta.size <= 512 * 1024 &&
      meta.nlink === 1 &&
      (await realpath(file)).normalize() === file.normalize(),
    '笔记已移走、超过 512 KB 或指向链接，请在 Basic Memory 中查看',
    409,
  )
  return hash(await readFile(file))
}
const folder = 'ok-harness'
export function localMemory({ home = homedir(), open = connect } = {}) {
  let channel,
    identity,
    idle,
    working = false
  const handles = new Map()
  async function close() {
    clearTimeout(idle)
    const c = channel
    channel = null
    if (c) await c.close().catch(() => {})
  }
  async function call(a, session) {
    check(!working, '本机正在读取或保存其他记忆，请稍后重试', 409)
    check(['search', 'read', 'append', 'create'].includes(a.action), '不支持的记忆操作', 403)
    working = true
    clearTimeout(idle)
    const writing = ['append', 'create'].includes(a.action)
    let submitted = false
    try {
      const { name, root } = await current(home)
      const key = hash(JSON.stringify([name, root]))
      if (identity !== key) {
        await close()
        handles.clear()
        identity = key
      }
      const query = typeof a.query === 'string' ? a.query.trim().slice(0, 100) : ''
      const get = () => {
        const entry = handles.get(a.note)
        check(entry?.session === session && entry?.expires > Date.now(), '笔记选择已过期，请重新搜索', 409)
        return entry
      }
      const handle = (path, title) => {
        if (handles.size >= 500) handles.delete(handles.keys().next().value)
        const id = uid()
        handles.set(id, { session, path, expires: Date.now() + 1800000 })
        return { id, title: typeof title === 'string' ? title.slice(0, 180) : path.split('/').at(-1), path }
      }
      if (writing) check(a.confirm === true && a.project === name, '请先核对目标记忆项目和内容', 409)
      const entry = ['append', 'read'].includes(a.action) ? get() : null
      channel ??= await open(home, { name, root })
      const run = channel.run
      const fetchNote = async (path) => {
        const before = await version(root, path)
        const result = await run('read_note', { identifier: path, include_frontmatter: false })
        check(
          result.file_path === path && typeof result.content === 'string' && result.content.length <= 100000,
          '未能匹配完整笔记，请在 Basic Memory 中确认文件或缩短内容',
          409,
        )
        check(before === (await version(root, path)), '笔记有新修改，请重新载入', 409)
        return { revision: before, text: result.content }
      }
      if (a.action === 'search') {
        const items = []
        const results = query
          ? (await run('search_notes', { search_type: 'text', query, page_size: 36 })).results
          : [await run('read_note', { identifier: 'workspace-memory', include_frontmatter: false })]
        const paths = new Set()
        for (const item of results || []) {
          const path = item?.file_path
          if (!safePath(path) || paths.has(path)) continue
          paths.add(path)
          items.push(handle(path, item.type && item.type !== 'entity' ? null : item.title))
          if (items.length >= 18) break
        }
        return { project: name, items }
      }
      if (a.action === 'read') return { project: name, ...(await fetchNote(entry.path)) }
      const body = line(a.body, 12000).replaceAll('\r\n', '\n')
      const content =
        '## ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC · OK Harness\n\n' + body
      let path
      if (entry) {
        path = entry.path
        const prev = await fetchNote(path)
        check(prev.revision === a.revision, '笔记已更新，请重新读取后再追加', 409)
        check(prev.text.length + content.length < 100000, '笔记较长，请新建另一条记忆')
        submitted = true
        await run('edit_note', { identifier: path, operation: 'append', content: '\n\n' + content + '\n' })
      } else {
        const title = line(a.title, 72)
        check(
          /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _().&，、（）-]*$/u.test(title),
          '请输入简短标题，不要使用路径或特殊字符',
        )
        const dir = join(root, folder)
        const dest = await lstat(dir).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
        check(!dest || dest.isDirectory(), '记忆目录指向链接，请先检查')
        submitted = true
        const result = await run('write_note', { title, content, directory: folder, overwrite: false })
        path = result.file_path
        check(
          safePath(path) && path.startsWith(folder + '/'),
          '未确认新笔记。请检查标题是否重复并在本机核对。',
          409,
        )
      }
      // The index is committed before the local Markdown file materializes.
      // Poll only the file after a write. Never retry an edit or creation.
      for (const ms of [40, 80, 160, 240, 350, 500, 750, 900, 1200]) {
        const digest = await version(root, path).catch(() => null)
        if (digest && digest !== a.revision) break
        await delay(ms)
      }
      const saved = await fetchNote(path)
      check(
        saved.text.includes(content) && (!entry || saved.revision !== a.revision),
        '未能确认保存，请先检查原笔记，避免重复追加',
        409,
      )
      return { project: name, path, saved: true }
    } catch (error) {
      if (error.status) throw error
      await close()
      check(
        false,
        submitted
          ? '未确认写入结果，请先检查原笔记，避免重复追加'
          : 'Basic Memory 未返回有效结果，请检查本机 CLI 和默认项目',
        502,
      )
    } finally {
      working = false
      if (channel) idle = setTimeout(() => void close(), 90000).unref()
    }
  }
  return { call, close }
}
