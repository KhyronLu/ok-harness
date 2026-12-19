import React, { useEffect, useRef, useState } from 'react'
import { FileText, X, Image } from 'lucide-react'
import { api, Button, Sheet, PreviewContext } from './common'
const size = (n) =>
  n < 1024 ? n + ' B' : n < 1048576 ? Math.ceil(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
const photo = (f) => f.type.startsWith('image/')
const source = (f) => 'data:' + f.type + ';base64,' + f.data

export async function addFiles(picked, existing, imagesAllowed) {
  const incoming = Array.from(picked)
  const all = existing.concat(incoming)
  if (all.length > 6) throw Error('最多添加 6 个附件')
  if (all.some((f) => !f.size || f.size > 8388608)) throw Error('单个附件不能为空或超过 8 MB')
  if (all.reduce((n, f) => n + f.size, 0) > 12582912) throw Error('附件合计不能超过 12 MB')
  const data = await Promise.all(
    incoming.map((f) => {
      const type = f.type || 'text/plain'
      if (type.startsWith('image/') && !imagesAllowed) throw Error('图片请使用 Codex 或 Antigravity 单聊')
      if (type.startsWith('image/') && !['image/jpeg', 'image/png', 'image/webp'].includes(type))
        throw Error('请选择 PNG、JPEG 或 WebP 图片')
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () =>
          resolve({
            id: crypto.randomUUID(),
            name: f.name || '粘贴的图片.png',
            size: f.size,
            type,
            data: reader.result.split(',')[1],
          })
        reader.onerror = () => reject(Error('无法读取 ' + f.name))
        reader.readAsDataURL(f)
      })
    }),
  )
  return existing.concat(data)
}
function FileChip({ file, room, remove, preview }) {
  const anchor = useRef(),
    [full, set] = useState(file.data ? file : null),
    [failed, fail] = useState(false)
  useEffect(() => {
    if (!photo(file) || full || !room) return
    let alive = true
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((x) => x.isIntersecting)) return
        observer.disconnect()
        api('file', { id: room, fileId: file.id })
          .then((v) => {
            if (alive) set(v)
          })
          .catch(() => fail(true))
      },
      { rootMargin: '300px' },
    )
    observer.observe(anchor.current)
    return () => {
      alive = false
      observer.disconnect()
    }
  }, [room, file.id, full])
  return (
    <div ref={anchor} className={'file-chip' + (photo(file) ? ' photo' : '')}>
      <Button title={'预览 ' + file.name} onClick={() => preview(full || file)}>
        {photo(file) ? (
          full ? (
            <img src={source(full)} alt={file.name} />
          ) : failed ? (
            '重试'
          ) : (
            <Image size={22} />
          )
        ) : (
          <>
            <FileText size={22} />
            <span>
              <strong className="cut">{file.name}</strong>
              <small>{file.type === 'application/pdf' ? 'PDF · 文字' : size(file.size)}</small>
            </span>
          </>
        )}
      </Button>
      {remove && (
        <Button title={'移除 ' + file.name} className="remove" icon={X} onClick={() => remove(file.id)} />
      )}
    </div>
  )
}
export function Files({ files, room, remove }) {
  const [chosen, set] = useState(),
    [err, error] = useState('')
  const show = React.useContext(PreviewContext)
  if (!files?.length) return null
  const preview = async (f) => {
    if (room && show) return show({ kind: 'attachment', file: f, room })
    try {
      if (f.data && photo(f)) return set(f)
      if (!f.data) f = await api('file', { id: room, fileId: f.id })
      if (!photo(f) && !f.text && f.type !== 'application/pdf')
        f = { ...f, text: new TextDecoder().decode(Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))) }
      set(f)
    } catch (e) {
      error(e.message)
    }
  }
  return (
    <div className="files">
      {files.map((f) => (
        <FileChip key={f.id} file={f} {...{ room, remove, preview }} />
      ))}
      {err && <small role="alert">{err}</small>}
      {chosen && (
        <Sheet title={chosen.name} close={() => set(null)}>
          <div className="file-preview">
            {photo(chosen) ? (
              <img src={source(chosen)} alt={chosen.name} />
            ) : (
              <pre>{chosen.text || '发送时提取 PDF 文字，不包含扫描图像。'}</pre>
            )}
            <small>{size(chosen.size)}</small>
          </div>
        </Sheet>
      )}
    </div>
  )
}
