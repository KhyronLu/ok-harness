import React, { useEffect, useState, useRef, useLayoutEffect } from 'react'
import DOMPurify from 'dompurify'
import {
  Globe,
  Image,
  FileText,
  X,
  Plus,
  ArrowLeft,
  ArrowRight,
  RefreshCw,
  Copy,
  ChevronDown,
  ExternalLink,
  Expand,
  Shrink,
  PanelRightClose,
  LockKeyhole,
  FileSearch,
  LoaderCircle,
  Download,
  Check,
} from 'lucide-react'
import { PreviewContext, Button, Rich, api, publicURL } from './common'
import { Divider } from './panes'
import { Menu } from './choices'

const host = window.webkit?.messageHandlers?.okhPreview
const native = (cmd, data = {}) => host?.postMessage({ cmd, ...data })
const brief = (href) => {
  try {
    return decodeURIComponent(href.split('/').at(-1))
  } catch {
    return '本地文件'
  }
}
const picture = (f) => f?.type?.startsWith('image/')
const isWeb = (t) => t.kind === 'site'
const label = (t) =>
  isWeb(t) ? t.title || (t.url ? new URL(t.url).hostname : '新标签页') : t.file?.name || brief(t.href || '')
const make = (item) => ({ ...item, trail: item.url ? [item.url] : [], index: item.url ? 0 : -1, rev: 0 })
function HTMLView({ source }) {
  // Static report only. The outer application never executes report HTML.
  const html = React.useMemo(() => {
    const cleaned = DOMPurify.sanitize(source, {
      USE_PROFILES: { html: true },
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: [
        'script',
        'form',
        'input',
        'select',
        'button',
        'video',
        'audio',
        'iframe',
        'base',
        'link',
        'meta',
        'object',
        'embed',
      ],
      FORBID_ATTR: ['href', 'target', 'action', 'formaction', 'srcset', 'ping', 'download', 'autofocus'],
    })
    return (
      "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\"><style>body{font:15px/1.7 system-ui,sans-serif;padding:16px;overflow-wrap:anywhere}img{max-width:100%}pre{white-space:pre-wrap}</style>" +
      cleaned
    )
  }, [source])
  return <iframe sandbox="" referrerPolicy="no-referrer" srcDoc={html} title="静态报告" />
}
function FileView({ tab }) {
  const f = tab.file
  if (tab.error)
    return (
      <div className="preview-empty" role="alert">
        <FileSearch />
        <b>无法预览</b>
        <p>{tab.error}</p>
      </div>
    )
  if (!tab.loaded)
    return (
      <div className="preview-empty">
        <LoaderCircle className="spin" />
        正在读取文件…
      </div>
    )
  if (picture(f))
    return (
      <div className="preview-image">
        <img src={'data:' + f.type + ';base64,' + f.data} alt={f.name} />
      </div>
    )
  if (!tab.raw && /\.html?$/i.test(f.name)) return <HTMLView source={f.text} />
  if (!tab.raw && /\.(?:md|markdown|mdx)$/i.test(f.name))
    return (
      <div className="doc-markdown">
        <Rich body={f.text} />
      </div>
    )
  return <pre className="doc-plain">{f.text}</pre>
}
function NativeSite({ tab, blocked, update }) {
  const box = useRef()
  useLayoutEffect(() => {
    const node = box.current
    function place() {
      const rect = node.getBoundingClientRect()
      const hidden =
        !!document.querySelector('dialog[open],.pick-menu,.selection-float') ||
        document.body.classList.contains('resizing')
      native('place', { id: tab.key, hidden, x: rect.left, y: rect.top, w: rect.width, h: rect.height })
    }
    function state(event) {
      const v = event.detail
      if (!v || tab.key !== v.id) return
      const url = publicURL(v.url)
      update(tab.key, {
        loading: v.loading,
        siteError: v.failed,
        canBack: v.canBack,
        canForward: v.canForward,
        ...(url ? { url, title: String(v.title || '').slice(0, 200) } : {}),
      })
    }
    window.addEventListener('okh-browser', state)
    window.addEventListener('resize', place)
    const observer = new ResizeObserver(place)
    observer.observe(node)
    const mutate = new MutationObserver(place)
    mutate.observe(document.body, {
      attributes: true,
      attributeFilter: ['open', 'class'],
      childList: true,
      subtree: true,
    })
    // WebKit may defer ResizeObserver while a window is hidden. A divider
    // reset changes only the inline width variable, with no resize event.
    const pane = node.closest('.browser-pane')
    if (pane) mutate.observe(pane, { attributes: true, attributeFilter: ['style', 'class'] })
    native('show', { id: tab.key, url: tab.url })
    place()
    return () => {
      native('hide', { id: tab.key })
      observer.disconnect()
      mutate.disconnect()
      window.removeEventListener('okh-browser', state)
      window.removeEventListener('resize', place)
    }
  }, [tab.key])
  useLayoutEffect(() => {
    if (blocked) native('cover', { id: tab.key })
  }, [blocked])
  return (
    <div ref={box} className="native-browser">
      {tab.siteError && (
        <div className="preview-empty">
          <Globe />
          <b>网页未能加载</b>
          <p>检查网络，或从上方「打开」菜单前往系统浏览器。</p>
        </div>
      )}
    </div>
  )
}
export function BrowserPane({ request, room, close, toast }) {
  const [tabs, setTabs] = useState(() => [make(request)])
  const [key, select] = useState(request.key)
  const [expanded, expand] = useState(false)
  const [anchor, menu] = useState(null)
  const [address, edit] = useState('')
  const field = useRef(),
    strip = useRef()
  const uid = () => crypto.randomUUID()
  const tab = tabs.find((t) => t.key === key) || tabs[0]
  const site = isWeb(tab)
  const update = (id, fields) => setTabs((a) => a.map((t) => (t.key === id ? { ...t, ...fields } : t)))
  const insert = (item) => {
    const existing = tabs.find(
      (t) =>
        t.key === item.key ||
        (item.url && item.url === t.url) ||
        (item.href && item.href === t.href) ||
        (item.file?.id && t.file?.id === item.file.id),
    )
    if (existing) {
      select(existing.key)
      return
    }
    if (tabs.length >= 12) {
      toast('已打开 12 个标签，请先关闭一个')
      return
    }
    setTabs((items) => [...items, make(item)])
    select(item.key)
  }
  useLayoutEffect(() => {
    insert(request)
  }, [request.key])
  useLayoutEffect(() => {
    menu(null)
    strip.current?.querySelector('.tab-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (site && !tab.url) field.current?.focus()
  }, [tab.key])
  useEffect(() => {
    edit(tab.url || '')
  }, [tab.key, tab.url])
  useEffect(
    () => () => {
      native('closeAll')
    },
    [],
  )
  useEffect(() => {
    if (site || tab.loaded || tab.error) return
    let cancelled = false
    const show = async () => {
      const f =
        tab.kind === 'attachment'
          ? await api('file', { id: tab.room, fileId: tab.file.id })
          : await api('preview', { id: room, seq: tab.seq, href: tab.href })
      if (!picture(f) && f.text == null)
        f.text = new TextDecoder().decode(Uint8Array.from(atob(f.data), (v) => v.charCodeAt(0)))
      if (!cancelled) update(tab.key, { file: f, loaded: true })
    }
    show().catch((e) => {
      if (!cancelled) update(tab.key, { error: e.message })
    })
    return () => {
      cancelled = true
    }
  }, [tab.key, tab.rev])
  const remove = (t) => {
    native('close', { id: t.key })
    if (tabs.length === 1) {
      close()
      return
    }
    const next = tabs.filter((x) => x.key !== t.key)
    if (tab.key === t.key) select(next[Math.max(0, tabs.indexOf(t) - 1)].key)
    setTabs(next)
  }
  const navigate = (raw) => {
    const url = publicURL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw)
    if (!url) return toast('请填写不含账号密码的 HTTP 或 HTTPS 地址')
    const trail = [...tab.trail.slice(0, tab.index + 1), url]
    if (host && tab.url) native('navigate', { id: tab.key, url })
    update(tab.key, {
      url,
      trail,
      index: trail.length - 1,
      rev: tab.rev + 1,
      title: '',
      loading: true,
      siteError: false,
    })
    edit(url)
    field.current?.blur()
  }
  const step = (d) => {
    if (host) return native(d < 0 ? 'back' : 'forward', { id: tab.key })
    const index = tab.index + d
    update(tab.key, { url: tab.trail[index], index, loading: true })
  }
  const reload = () => {
    if (site && host) return native('reload', { id: tab.key })
    update(tab.key, { rev: tab.rev + 1, loaded: false, error: null, loading: true })
  }
  const copy = async () => {
    menu(null)
    try {
      await navigator.clipboard.writeText(site ? tab.url : tab.file?.location || tab.href || tab.file.name)
      toast(site ? '已复制网址' : '已复制文件位置或名称')
    } catch {
      toast('无法使用剪贴板')
    }
  }
  const save = () => {
    menu(null)
    const f = tab.file
    const name = picture(f) ? f.name : f.name.replace(/\.pdf$/i, '') + '.txt'
    if (host) return native('save', picture(f) ? { name, data: f.data } : { name, text: f.text })
    const a = document.createElement('a')
    const blob = picture(f)
      ? new Blob([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], { type: f.type })
      : new Blob([f.text], { type: 'text/plain' })
    const src = URL.createObjectURL(blob)
    a.download = name
    a.href = src
    a.click()
    setTimeout(() => URL.revokeObjectURL(src), 60000)
  }
  const blank = () => insert({ key: uid(), kind: 'site' })
  const hasText = tab.loaded && !picture(tab.file)
  const toggleText = hasText && /\.(md|markdown|mdx|html?)$/i.test(tab.file.name)
  return (
    <aside className={'browser-pane' + (expanded ? ' expanded' : '')} aria-label="右侧预览">
      {!expanded && <Divider pane="browser" />}
      <div className="tabstrip">
        <div className="tab-items" ref={strip}>
          {tabs.map((t) => (
            <div key={t.key} className={t.key === tab.key ? 'tab-current' : ''}>
              <Button
                aria-pressed={t.key === tab.key}
                title={label(t)}
                icon={isWeb(t) ? Globe : picture(t.file) ? Image : FileText}
                onClick={() => select(t.key)}
              >
                <span className="cut">{label(t)}</span>
              </Button>
              <Button title={'关闭标签 ' + label(t)} icon={X} onClick={() => remove(t)} />
            </div>
          ))}
        </div>
        <Button title="新标签页" icon={Plus} onClick={blank} />
        <span className="spacer" />
        <Button
          title={expanded ? '恢复预览' : '放大预览'}
          icon={expanded ? Shrink : Expand}
          onClick={() => expand(!expanded)}
        />
        <Button title="关闭预览" icon={PanelRightClose} onClick={close} />
      </div>
      <div className="browser-toolbar">
        {site && (
          <>
            <Button
              title="后退"
              icon={ArrowLeft}
              disabled={host ? !tab.canBack : tab.index <= 0}
              onClick={() => step(-1)}
            />
            <Button
              title="前进"
              icon={ArrowRight}
              disabled={host ? !tab.canForward : tab.index >= tab.trail.length - 1}
              onClick={() => step(1)}
            />
          </>
        )}
        <Button title="重新载入" icon={RefreshCw} disabled={site && !tab.url} onClick={reload} />
        {site ? (
          <form
            className="web-address"
            onSubmit={(e) => {
              e.preventDefault()
              navigate(address.trim())
            }}
          >
            {tab.url?.startsWith('https:') && <LockKeyhole size={13} />}
            <input
              ref={field}
              spellCheck={false}
              aria-label="网址"
              value={address}
              onFocus={(e) => e.target.select()}
              onChange={(e) => edit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  edit(tab.url || '')
                  e.target.blur()
                }
              }}
              placeholder="输入网址"
              autoComplete="off"
            />
          </form>
        ) : (
          <span className="web-address cut" title={tab.file?.location || tab.href}>
            {tab.file?.location || tab.href || tab.file?.name}
          </span>
        )}
        <Button
          title={site ? '复制网址' : '复制文件位置'}
          icon={Copy}
          disabled={site && !tab.url}
          onClick={copy}
        />
        <Button
          title="打开方式"
          className="browser-open"
          disabled={site && !tab.url}
          onClick={(e) => menu(anchor ? null : e.currentTarget)}
        >
          打开
          <ChevronDown size={13} />
        </Button>
      </div>
      {anchor && (
        <Menu anchor={anchor} label="打开方式" close={() => menu(null)} className="open-method">
          <Button className="choice" icon={Check} onClick={() => menu(null)}>
            在右侧预览
          </Button>
          {site ? (
            <a
              className="choice"
              rel="noopener noreferrer"
              target="_blank"
              href={tab.url}
              onClick={() => menu(null)}
            >
              <ExternalLink size={17} />
              在浏览器中打开
            </a>
          ) : (
            <>
              {toggleText && (
                <Button
                  className="choice"
                  icon={FileText}
                  onClick={() => {
                    update(tab.key, { raw: !tab.raw })
                    menu(null)
                  }}
                >
                  {tab.raw ? '显示预览' : '查看源码'}
                </Button>
              )}
              <Button className="choice" icon={Download} disabled={!tab.loaded} onClick={save}>
                {hasText ? '另存为文本' : '另存图片'}
              </Button>
            </>
          )}
          <Button icon={Copy} className="choice" onClick={copy}>
            {site ? '复制网址' : '复制文件位置'}
          </Button>
        </Menu>
      )}
      <div className="browser-page" key={tab.key}>
        {!site ? (
          <PreviewContext.Provider value={null}>
            <FileView tab={tab} />
          </PreviewContext.Provider>
        ) : !tab.url ? (
          <div className="preview-empty">
            <Globe />
            <b>在右侧浏览</b>
            <p>输入网址，或点击对话中的链接。</p>
          </div>
        ) : host ? (
          <NativeSite tab={tab} blocked={!!anchor} update={update} />
        ) : (
          <>
            <iframe
              key={tab.rev}
              title="网页预览"
              src={tab.url}
              sandbox="allow-scripts allow-forms"
              referrerPolicy="no-referrer"
              allow="camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'"
            />
            <div className="browser-note">
              若网站限制嵌入或需要登录，
              <a target="_blank" rel="noopener noreferrer" href={tab.url}>
                在浏览器中打开
              </a>
            </div>
          </>
        )}
      </div>
      {site && host && tab.url && (
        <div className="browser-note">{tab.loading ? '正在载入…' : '独立浏览会话 · 不共用浏览器登录'}</div>
      )}
      {hasText && /\.html?$/i.test(tab.file.name) && (
        <div className="browser-note">本机静态预览 · 脚本和外部资源已停用</div>
      )}
    </aside>
  )
}
