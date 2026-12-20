import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { prepareFiles } from './files.mjs'
import { verifyProject } from './projects.mjs'
import { presentMessage } from './imported.mjs'
import { check } from './store.mjs'
import { windows, windowsPath, samePath } from './windows.mjs'

function decodePath(href) {
  if (typeof href !== 'string' || !href || href.length > 5000 || href.startsWith('//')) return
  try {
    const bare = href.split(/[?#]/)[0]
    if (!bare || (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(bare) && !bare.startsWith('file:///'))) return
    const path = bare.startsWith('file:///') ? fileURLToPath(bare) : decodeURIComponent(bare)
    if (windows) {
      const name = path.replace(/:\d+(?::\d+)?$/, '')
      if (!name || name.split(/[\\/]/).includes('..')) return
      if (isAbsolute(name)) return windowsPath(name)
      if (!name.includes(':') && windowsPath(resolve('C:\\', name))) return name
      return
    }
    if (!path || /[\x00-\x1f\\]/.test(path) || path.split('/').includes('..')) return
    return path.replace(/:\d+(?::\d+)?$/, '').normalize('NFC')
  } catch {
    return
  }
}
function linked(body, path) {
  const queue = [fromMarkdown(body)]
  while (queue.length) {
    const node = queue.pop()
    if (['link', 'image', 'definition'].includes(node.type) && decodePath(node.url) === path) return true
    if (node.children) queue.push(...node.children)
  }
  return false
}
const privateName =
  /(^|[_-])(?:\.?env|secret[s]?|oauth|access[-_]?token|credentials?|passwd|[a-z0-9_-]*private[-_]?key|auth|tokens?|cookies?|passwords?|id_rsa|id_ed25519|api[-_]?keys?)(?=[._-]|$)/i
function safeRelative(root, path) {
  const rel = relative(root, path)
  return (
    !!rel && !isAbsolute(rel) && rel.split(sep).every((p) => p && !p.startsWith('.') && !privateName.test(p))
  )
}
// A preview is not a general-purpose path API. A local paired client must
// supply a real link from a specific message and the owning project.
export async function projectPreview(
  s,
  project,
  args,
  visuals = join(homedir(), '.codex', 'visualizations'),
) {
  const r = s.room(args.id)
  const path = decodePath(args.href)
  check(path && Number.isSafeInteger(args.seq) && args.seq > 0, '无法识别文件链接')
  const m = s.read(r.id, args.seq - 1, 1)[0]
  check(m?.seq === args.seq && linked(presentMessage(r, m).body, path), '请从原消息打开文件', 403)
  const projectRoot = project?.id && r.project === project.id ? await verifyProject(s, project) : null
  const candidate = isAbsolute(path) ? path : projectRoot && resolve(projectRoot, path)
  check(candidate, '这条对话未关联项目')
  const root = [projectRoot, visuals].find((dir) => dir && safeRelative(dir, candidate))
  check(root, '仅预览项目或本机报告目录中的普通文件', 403)
  const name = basename(candidate)
  const ext = extname(name).toLowerCase()
  check(
    /^\.(?:png|jpe?g|webp|pdf|md|mdx|markdown|txt|log|csv|tsv|json|html?|css|py|js|mjs|cjs|jsx|tsx?|toml|rs|java|c|cpp|cc|h|hpp|swift|sh|ya?ml|xml|ini|go|sql)$/.test(
      ext,
    ),
    '暂不支持此文件格式',
  )
  const base = await realpath(root).catch(() => null)
  const actual = await realpath(candidate).catch(() => null)
  check(base && actual, '文件已移动、无权访问或不存在', 404)
  check(
    samePath(actual.normalize('NFC'), resolve(base, relative(root, candidate)).normalize('NFC')) &&
      safeRelative(base, actual),
    '不能预览符号链接',
    403,
  )
  const file = await open(actual, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    () => null,
  )
  check(file, '无法读取此文件')
  let bytes
  try {
    const st = await file.stat()
    check(st.isFile() && st.size > 0 && st.size <= 8 * 1024 * 1024, '仅预览 8 MB 内的非空普通文件')
    const buf = Buffer.alloc(st.size)
    const n = await file.read(buf, 0, buf.length, 0)
    check(n.bytesRead === st.size, '读取未完成，请稍后重试')
    bytes = buf
  } finally {
    await file.close()
  }
  const [result] = await prepareFiles([{ name, data: bytes.toString('base64') }])
  return {
    name,
    type: result.type,
    size: result.size,
    location: actual,
    ...(result.type.startsWith('image/') ? { data: result.data } : { text: result.text }),
  }
}
