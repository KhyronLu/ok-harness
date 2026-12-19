import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Gauge,
  ShieldCheck,
  ShieldAlert,
  LockKeyhole,
  FolderPen,
  SlidersHorizontal,
  Activity,
} from 'lucide-react'
import { Avatar, Button, Sheet, effortLabel } from './common'

export function Menu({ anchor, close, children, label, align = 'right', className = '' }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const el = ref.current
    function place() {
      const rect = anchor.getBoundingClientRect()
      const maxW = Math.min(360, window.innerWidth - 20)
      el.style.width = maxW + 'px'
      const x = align === 'right' ? rect.right - maxW : rect.left
      el.style.left = Math.max(10, Math.min(x, window.innerWidth - maxW - 10)) + 'px'
      const up = rect.top,
        down = window.innerHeight - rect.bottom
      const above = up > down || up >= 380
      el.style.maxHeight = Math.min(492, Math.max(164, (above ? up : down) - 20)) + 'px'
      el.style.bottom = above ? window.innerHeight - rect.top + 8 + 'px' : 'auto'
      el.style.top = above ? 'auto' : rect.bottom + 8 + 'px'
    }
    place()
    const stop = (e) => {
      if (!el.contains(e.target) && !anchor.contains(e.target)) close()
    }
    const keys = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        anchor.focus()
      }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
      const choices = [...el.querySelectorAll('button:not(:disabled)')]
      if (!choices.length) return
      e.preventDefault()
      const i = choices.indexOf(document.activeElement)
      choices[(i + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length].focus()
    }
    document.addEventListener('pointerdown', stop, true)
    document.addEventListener('keydown', keys)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      document.removeEventListener('pointerdown', stop, true)
      document.removeEventListener('keydown', keys)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor, align, close])
  return createPortal(
    <div className={'pick-menu ' + className} ref={ref} role="dialog" aria-label={label}>
      {children}
    </div>,
    document.body,
  )
}
const format = (n) => (Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—')
const short = (n) =>
  n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n)
const speed = (n) => (n != null ? n.toFixed(1) : '—')
export const displayName = (m) =>
  m?.label?.replace(/^(GPT-[\d.]+)-/i, '$1 ').replace(/^Gemini 4 /, 'Gemini ') || m?.id
const level = (v) => (v === 'persistent' ? 'Persistent' : effortLabel(v))
function contextText(u, unit) {
  if (!u?.used) return '上下文'
  const hint = u.estimatedUsed ? '≈' : ''
  if (unit === 'used' || !u.window) return hint + short(u.used) + ' tok'
  if (unit === 'left') return hint + short(Math.max(0, u.window - u.used)) + ' 可用'
  return hint + ((u.used / u.window) * 100).toFixed(1) + '%'
}
function Usage({ u, unit, setUnit, rate, setRate, back }) {
  const row = (k, v) => (
    <div className="stat" key={k}>
      <span>{k}</span>
      <strong>{v}</strong>
    </div>
  )
  const shown = (n, est) => (n == null ? '—' : (est ? '约 ' : '') + format(n))
  const seconds = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(2) + ' 秒')
  return (
    <>
      <div className="cap">
        {back && <Button title="返回模型" icon={ArrowLeft} onClick={back} />}用量
        {u?.live ? ' · 生成中' : u?.preview ? ' · 接续预览' : u ? ' · 最近一轮' : ''}
      </div>
      {u ? (
        <div className="stats">
          <div className="cut" title={u.model}>
            {u.via}
            {u.model ? ' · ' + u.model : ''}
          </div>
          {row(
            u.estimatedUsed ? '可见文本估算' : '上下文已用',
            shown(u.used, u.estimatedUsed) + (u.window ? ' / ' + format(u.window) : '') + ' tok',
          )}
          {u.window && <progress value={u.used} max={u.window} />}
          {!u.preview && (
            <>
              {row('输入', shown(u.input, u.estimatedInput))}
              {u.cached != null && row('其中命中缓存', format(u.cached))}
              {row('输出', shown(u.output, u.estimatedOutput))}
              {u.reasoning != null && row('其中推理', format(u.reasoning))}
              {row('首段文字', seconds(u.ttftMs))}
              {row('本轮用时', seconds(u.durationMs))}
              {row(
                u.isStreamed ? '生成速度' : '整轮均速',
                (u.estimatedOutput ? '≈ ' : '') + speed(u.tps) + ' tok/s',
              )}
              {u.isStreamed &&
                row('整轮均速', (u.estimatedOutput ? '≈ ' : '') + speed(u.wholeTps) + ' tok/s')}
            </>
          )}
          {u.history &&
            row(
              '接续历史',
              u.history.included + ' / ' + u.history.total + ' 条' + (u.history.partial ? ' · 已节选' : ''),
            )}
          {u.preview ? (
            <p>按最近可接续的历史文本估算，实际用量以发出后的模型报告为准。原会话未提供速度。</p>
          ) : (
            <p>
              {u.source ? u.source + ' 返回用量。' : ''}
              {u.estimatedUsed || u.estimatedInput || u.estimatedOutput
                ? '“约”和 ≈ 按可见文本估算，不含不可见的工具或系统开销。'
                : ''}
              {!u.window ? '此通道未报告窗口上限。' : ''}均速包括等待时间。
            </p>
          )}
        </div>
      ) : (
        <p>发送消息后显示用量。模型未提供的数据会标注估算或暂不显示。</p>
      )}
      <div className="stat pref">
        <span>上下文显示</span>
        <select aria-label="上下文显示" value={unit} onChange={(e) => setUnit(e.target.value)}>
          <option value="percent">已用比例</option>
          <option value="used">已用 token</option>
          <option value="left">剩余 token</option>
        </select>
      </div>
      <div className="stat pref">
        <span>速度显示</span>
        <select aria-label="速度显示" value={rate} onChange={(e) => setRate(e.target.value)}>
          <option value="auto">优先生成速度</option>
          <option value="whole">整轮均速</option>
        </select>
      </div>
    </>
  )
}
function usePref(key, fallback) {
  const [state, set] = useState(localStorage.getItem(key) || fallback)
  return [
    state,
    (v) => {
      localStorage.setItem(key, v)
      set(v)
    },
  ]
}
export function ModelTools({ a, value, effort, change, disabled, refresh, original, u }) {
  const models = a?.models || []
  const selected = models.find((m) => m.id === value)
  const current = selected || models.find((m) => m.id === a?.model) || models[0]
  const inherit = original && !selected
  const [menu, set] = useState(),
    [busy, wait] = useState(false)
  const [unit, setUnit] = usePref('usage-unit', 'percent'),
    [rate, setRate] = usePref('usage-speed', 'auto')
  const close = () => set(null)
  const trigger = (type) => (ev) => set(menu?.type === type ? null : { type, anchor: ev.currentTarget })
  const open = (type, props = {}) => set({ ...menu, ...props, type })
  const chosen = menu?.model
  const pick = async (m, v) => {
    wait(true)
    try {
      await change(m.id, v)
      close()
    } finally {
      wait(false)
    }
  }
  const ratio = u?.window ? Math.min(100, (u.used / u.window) * 100) : 0
  const tps = rate === 'whole' ? u?.wholeTps : u?.tps
  const pct = contextText(u, unit)
  const name = inherit ? '沿用 Orca 模型' : displayName(current)
  return (
    <>
      <div className="usage-buttons">
        <Button className="usage-amount" title="查看上下文和用量" onClick={trigger('usage')}>
          <span
            className={'context-ring' + (ratio > 85 ? ' warning' : '')}
            style={{ '--used': ratio + '%' }}
          />
          <span>{pct}</span>
        </Button>
        <Button
          title="查看生成速度"
          className={'usage-speed' + (tps != null ? ' measured' : '')}
          onClick={trigger('speed')}
        >
          <Gauge size={16} />
          <span>
            {tps != null && u.estimatedOutput ? '≈' : ''}
            {speed(tps)} tok/s
          </span>
        </Button>
      </div>
      {models.length ? (
        <Button
          className="model-trigger"
          title="选择模型与推理强度"
          onClick={trigger('model')}
          aria-expanded={!!menu?.type && menu.type !== 'usage' && menu.type !== 'speed'}
        >
          <span className="cut">{name}</span>
          {!inherit && current.efforts?.length > 0 && (
            <span className="strength">{level(effort || current.defaultEffort) || '默认'}</span>
          )}
          <ChevronDown size={14} />
        </Button>
      ) : (
        <span className="cut model-name">{a?.name}</span>
      )}
      {menu && (
        <Menu
          close={close}
          anchor={menu.anchor}
          label={menu.type === 'model' ? '模型' : menu.type === 'level' ? '推理强度' : '用量'}
        >
          {menu.type === 'model' ? (
            <>
              <div className="cap">
                模型 <span className="spacer" />
                <small>{a.name}</small>
                <Button
                  icon={RefreshCw}
                  title="刷新模型"
                  disabled={busy}
                  className={busy ? 'rotating' : ''}
                  onClick={async () => {
                    wait(true)
                    try {
                      await refresh()
                    } finally {
                      wait(false)
                    }
                  }}
                />
              </div>
              {disabled && <p>回复完成后可切换模型和强度。</p>}
              <div className="pick-list">
                {models.map((m) => {
                  const active = m.id === current.id && !inherit
                  return (
                    <Button
                      className="choice"
                      key={m.id}
                      onClick={() => (m.efforts?.length ? open('level', { model: m }) : pick(m, ''))}
                      disabled={disabled || busy}
                      aria-pressed={active}
                    >
                      <Avatar id={a.id} />
                      <span className="cut">{displayName(m)}</span>
                      <small>{level(active ? effort || m.defaultEffort : m.defaultEffort)}</small>
                      <span className="spacer" />
                      {active ? <Check size={16} /> : !!m.efforts?.length && <ChevronRight size={15} />}
                    </Button>
                  )
                })}
              </div>
              <div className="pick-foot">
                <Button icon={Gauge} onClick={() => open('details')}>
                  查看用量
                  <span className="spacer" />
                  <ChevronRight size={16} />
                </Button>
              </div>
            </>
          ) : menu.type === 'level' ? (
            <>
              <div className="cap">
                <Button title="返回模型" icon={ArrowLeft} onClick={() => open('model')} />
                <span className="cut">{displayName(chosen)}</span>
                <span className="spacer" />
                推理强度
              </div>
              <div className="pick-list">
                {[
                  {
                    value: '',
                    label: '默认' + (chosen.defaultEffort ? ' · ' + level(chosen.defaultEffort) : ''),
                  },
                  ...chosen.efforts,
                ].map((o) => (
                  <Button
                    className="choice"
                    key={o.value}
                    disabled={disabled || busy}
                    onClick={() => pick(chosen, o.value)}
                  >
                    <Activity size={16} />
                    {o.value ? level(o.value) : o.label}
                    <span className="spacer" />
                    {chosen.id === current.id && !inherit && (effort || '') === o.value && (
                      <Check size={17} />
                    )}
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <Usage
              {...{ u, unit, setUnit, rate, setRate }}
              back={menu.type === 'details' ? () => open('model') : null}
            />
          )}
        </Menu>
      )}
    </>
  )
}
export function ConfirmAccess({ close, confirm, project }) {
  return (
    <Sheet title="允许本轮完全访问？" close={close}>
      <div className="warning-content">
        <p>
          Codex 将能运行命令、联网、读写{project ? '「' + project + '」以外的' : ''}
          本机文件，不再逐项询问。仅对下一次发送生效，请确认你信任消息和附件内容。
        </p>
        <footer>
          <Button onClick={close}>取消</Button>
          <Button className="grant" onClick={confirm}>
            允许本轮完全访问
          </Button>
        </footer>
      </div>
    </Sheet>
  )
}
export function Access({ a, project, local, value, onChange, disabled, images }) {
  const [anchor, set] = useState(),
    [confirm, show] = useState(false)
  const codex = a.id === 'codex',
    agy = a.id === 'antigravity',
    linked = !!project
  const original = linked && !a.desktop && !a.external
  const direct = linked && images
  const current = value || (direct ? (codex ? 'read-only' : 'sandbox') : '')
  const options = [
    ...(!direct
      ? [
          {
            id: '',
            label: original
              ? 'Orca 管理'
              : codex
                ? '只读'
                : agy
                  ? '沙盒'
                  : a.desktop
                    ? 'Grok Bot'
                    : a.external
                      ? '外部成员'
                      : '成员默认',
            icon: original ? SlidersHorizontal : ShieldCheck,
            detail: original
              ? '使用项目的 Orca 会话及其权限设置。'
              : codex
                ? '在临时目录中只读运行，限制网络访问。'
                : agy
                  ? '使用 Antigravity 本机沙盒。'
                  : '此成员使用原应用的权限。',
          },
        ]
      : []),
    ...(local && linked && codex
      ? [{ id: 'read-only', label: '只读', icon: LockKeyhole, detail: '可读取项目，不允许写入。' }]
      : []),
    ...(local && linked && agy
      ? [{ id: 'sandbox', label: '沙盒', icon: ShieldCheck, detail: '在项目内通过 Antigravity 沙盒运行。' }]
      : []),
    ...(local && codex
      ? [
          ...(linked
            ? [
                {
                  id: 'workspace-write',
                  label: '项目读写',
                  icon: FolderPen,
                  detail: '可在工作区和临时目录内写入，限制联网。',
                },
              ]
            : []),
          {
            id: 'danger-full-access',
            label: '完全访问',
            icon: ShieldAlert,
            detail: '允许本机读写、命令和网络，仅本轮生效。',
          },
        ]
      : []),
  ]
  const active = options.find((o) => o.id === current) || options[0]
  return (
    <>
      <Button
        className={'access-trigger' + (current === 'danger-full-access' ? ' danger' : '')}
        title="选择访问权限"
        disabled={disabled}
        onClick={(ev) => set(anchor ? null : ev.currentTarget)}
        icon={active?.icon || ShieldCheck}
      >
        <span>{active?.label || '本机'}</span>
        <ChevronDown size={13} />
      </Button>
      {anchor && (
        <Menu anchor={anchor} align="left" label="访问权限" close={() => set(null)}>
          <div className="cap">访问权限</div>
          {direct && <p>图片将通过本机模型发送，本轮不调用 Orca。</p>}
          {options.map((o) => (
            <Button
              key={o.id}
              className={'choice access-option' + (o.id === 'danger-full-access' ? ' danger' : '')}
              onClick={() => {
                set(null)
                if (o.id === 'danger-full-access') show(true)
                else onChange(o.id)
              }}
            >
              <o.icon size={18} />
              <div>
                {o.label}
                <small>{o.detail}</small>
              </div>
              {active === o && <Check size={16} />}
            </Button>
          ))}
          {!local && <p>权限切换仅限本机。</p>}
        </Menu>
      )}
      {confirm && (
        <ConfirmAccess
          project={project?.name}
          close={() => show(false)}
          confirm={() => {
            show(false)
            onChange('danger-full-access')
          }}
        />
      )}
    </>
  )
}
