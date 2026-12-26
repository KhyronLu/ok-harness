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
  ShieldQuestion,
  LockKeyhole,
  FolderPen,
  Activity,
  Search,
  MessagesSquare,
} from 'lucide-react'
import { Avatar, Button, Sheet, effortLabel } from './common'
import { ContextPanel } from './context'

export function Menu({ anchor, close, children, label, align = 'right', className = '' }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const el = ref.current
    function place() {
      const rect = anchor.getBoundingClientRect()
      const maxW = Math.min(
        className === 'context-menu'
          ? 392
          : className === 'unified'
            ? 408
            : className === 'open-method'
              ? 242
              : 360,
        window.innerWidth - 20,
      )
      // Constrain the first frame too, before the resize handler receives
      // the new viewport (notably when a split view collapses).
      el.style.width = 'min(' + maxW + 'px, 100vw - 20px)'
      const x = align === 'right' ? rect.right - maxW : rect.left
      el.style.left = 'clamp(10px, ' + x + 'px, 100vw - ' + (maxW + 10) + 'px)'
      const up = rect.top,
        down = window.innerHeight - rect.bottom
      const above = up > down || up >= 380
      el.style.maxHeight =
        Math.min(className === 'context-menu' ? 780 : 492, Math.max(164, (above ? up : down) - 20)) + 'px'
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
      if (e.isComposing || !['ArrowDown', 'ArrowUp'].includes(e.key)) return
      if (['SELECT', 'TEXTAREA'].includes(e.target.tagName)) return
      if (e.target.tagName === 'INPUT') {
        e.preventDefault()
        el.querySelector('.pick-list button:not(:disabled)')?.focus()
        return
      }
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
  }, [anchor, align, close, className])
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
const level = effortLabel
function contextText(u, unit) {
  if (!u?.used) return '上下文'
  const hint = u.estimatedUsed ? '≈' : ''
  if (unit === 'used' || !u.window) return hint + short(u.used) + ' tok'
  if (unit === 'left') return hint + short(Math.max(0, u.window - u.used)) + ' 可用'
  return hint + ((u.used / u.window) * 100).toFixed(1) + '%'
}
function Usage({ u, unit, setUnit, rate, setRate, back, dashboard }) {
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
      {dashboard && (
        <Button className="choice uc-link" icon={Activity} onClick={dashboard}>
          用量中心 · 请求、缓存与额度
          <span className="spacer" />
          <ChevronRight size={16} />
        </Button>
      )}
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
              {u.cached != null &&
                row(
                  '其中命中缓存',
                  format(u.cached) +
                    (u.input > 0 ? ' · ' + ((100 * u.cached) / u.input).toFixed(1) + '%' : ''),
                )}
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
              u.history.session
                ? '沿用会话，只发送新消息'
                : u.history.included + ' / ' + u.history.total + ' 条' + (u.history.partial ? ' · 已节选' : ''),
            )}
          {!!u.history?.retrieved && row('按问题找回', u.history.retrieved + ' 条')}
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
export function ModelTools({
  a,
  value,
  effort,
  change,
  disabled,
  refresh,
  native,
  client,
  u,
  providers,
  dashboard,
  groupFrom,
  handoff,
  continuing,
  context,
}) {
  const windowMode = client || ['window', 'appServer'].includes(native?.channel)
  const pickerModels = (provider) => (provider?.models || []).map((model) =>
    windowMode && provider.id === a.id && model.windowEfforts
      ? { ...model, efforts: model.windowEfforts } : model,
  )
  const models = pickerModels(a)
  const selected = models.find((m) => m.id === value)
  const current = native || client ? selected : selected || models.find((m) => m.id === a?.model) || models[0]
  const [menu, set] = useState(),
    [busy, wait] = useState(false)
  const [unit, setUnit] = usePref('usage-unit', 'percent'),
    [rate, setRate] = usePref('usage-speed', 'auto')
  const close = () => set(null)
  const trigger = (type) => (ev) => set(menu?.type === type ? null : { type, anchor: ev.currentTarget })
  const open = (type, props = {}) => set({ ...menu, ...props, type })
  const chosen = menu?.model
  const multi = !!providers?.length && !!handoff
  const currentChoice = menu?.provider || a
  const list = multi
    ? windowMode && !providers.some((p) => p.id === a.id)
      ? [a, ...providers]
      : providers
    : [a]
  const query = menu?.query?.trim().toLowerCase()
  const focused = list.find((x) => x.id === (menu?.tab || a?.id)) || list[0]
  const choices = (query ? list : [focused]).flatMap((x) =>
    pickerModels(x)
      .filter(
        (m) =>
          !query || [x.name, x.id, m.label, m.id, displayName(m)].join(' ').toLowerCase().includes(query),
      )
      .map((m) => ({ m, provider: x })),
  )
  const pick = async (m, v, provider = currentChoice) => {
    if (native && !native.tunable && provider.id === a.id && menu.type !== 'fork') {
      if (m.id === value && (effort || '') === v) return close()
      return open('fork', { model: m, provider, effort: v })
    }
    wait(true)
    try {
      if (provider.id !== a.id) await handoff(provider.id, m.id, v)
      else {
        const effort = windowMode || (native?.tunable && a.id === 'antigravity')
          ? v || m.defaultEffort || '' : v
        await change(m.id, effort)
      }
      close()
    } finally {
      wait(false)
    }
  }
  const ratio = u?.window ? Math.min(100, (u.used / u.window) * 100) : 0
  const inspecting = menu?.type === 'usage' && !!context
  const group = !!context?.room?.group
  const tps = rate === 'whole' ? u?.wholeTps : u?.tps
  const pct = contextText(u, unit)
  const name = displayName(current) ||
    (client ? '跟随客户端模型' : native ? [value, level(effort)].filter(Boolean).join(' ') || a.name + ' · 选择模型' : '选择接续成员')
  return (
    <>
      <div className={'usage-buttons' + (group ? ' group-usage' : '')}>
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
      {group ? null : models.length || multi ? (
        <Button
          className="model-trigger"
          title="选择模型与推理强度"
          onClick={trigger('model')}
          aria-expanded={!!menu?.type && menu.type !== 'usage' && menu.type !== 'speed'}
        >
          {multi && (
            <span className="provider-mark" title={a.name}>
              <Avatar id={a.id} />
            </span>
          )}
          <span className="cut">{name}</span>
          {current?.efforts?.length > 0 && (
            <span className="strength">{level(effort || (!native && current.defaultEffort)) || 'Default'}</span>
          )}
          <ChevronDown size={14} />
        </Button>
      ) : (
        <span className="cut model-name">{client || native ? name : a?.name}</span>
      )}
      {menu && (
        <Menu
          close={close}
          anchor={menu.anchor}
          className={
            inspecting ? 'context-menu' : multi && ['model', 'level'].includes(menu.type) ? 'unified' : ''
          }
          label={
            inspecting
              ? '上下文'
              : menu.type === 'model'
                ? '模型'
                : menu.type === 'level'
                  ? '推理强度'
                  : menu.type === 'fork' ? '切换到独立续写' : '用量'
          }
        >
          {menu.type === 'model' ? (
            <>
              <div className="cap">
                {multi ? (
                  <>
                    <Search size={16} />
                    <input
                      type="search"
                      className="model-search"
                      aria-label="搜索所有模型和成员"
                      placeholder="搜索所有模型和成员"
                      value={menu.query || ''}
                      onChange={(e) => open('model', { query: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          e.currentTarget
                            .closest('.pick-menu')
                            .querySelector('.pick-list button:not(:disabled)')
                            ?.click()
                        }
                      }}
                    />
                  </>
                ) : (
                  <>
                    模型 <span className="spacer" />
                    <small>{a.name}</small>
                  </>
                )}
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
              {focused?.observed && <p>{focused.shared
                ? '暂时无法连接 Codex 本地服务，显示已缓存的选项。'
                : '仅列出历史中用过的模型，其他选项可在原窗口切换。'}</p>}
              <div className="model-columns">
                {multi && (
                  <div className="agent-rail" role="group" aria-label="切换成员">
                    {list.map((x) => (
                      <Button
                        title={x.name + ' 的模型'}
                        key={x.id}
                        aria-pressed={!query && focused?.id === x.id}
                        onClick={() => open('model', { tab: x.id, query: '' })}
                      >
                        <Avatar id={x.id} />
                      </Button>
                    ))}
                  </div>
                )}
                <div className="pick-list" key={focused?.id + (query || '')}>
                  {multi && <div className="model-section">{query ? '搜索结果' : focused?.name}</div>}
                  {!choices.length && <p>没有匹配的模型，请更换关键词或刷新。</p>}
                  {choices.map(({ m, provider }) => {
                    const active = provider.id === a.id && m.id === current?.id
                    return (
                      <Button
                        className="choice"
                        key={provider.id + m.id}
                        title={provider.name + ' · ' + displayName(m)}
                        onClick={() =>
                          m.efforts?.length ? open('level', { model: m, provider }) : pick(m, '', provider)
                        }
                        disabled={disabled || busy}
                        aria-pressed={active}
                      >
                        {!multi && <Avatar id={provider.id} />}
                        <span className="cut">
                          {multi && query && <small>{provider.name} · </small>}
                          {displayName(m)}
                        </span>
                        <small>{level(active ? effort || m.defaultEffort : m.defaultEffort)}</small>
                        <span className="spacer" />
                        {active ? <Check size={16} /> : !!m.efforts?.length && <ChevronRight size={15} />}
                      </Button>
                    )
                  })}
                </div>
              </div>
              {(multi || native) && continuing && (
                <p className="handoff-hint">{native
                  ? native.tunable
                    ? native.channel === 'appServer'
                      ? '沿用 Codex 原会话权限。模型和推理强度在下一条消息生效，审批请求会在本机显示。'
                      : native.channel === 'window'
                      ? '发送时在原客户端切换模型，沿用窗口权限。换成员会独立续写。'
                      : '选定后通过 CLI 写回原会话，项目只读。换成员或建群会独立续写。'
                    : '原端控制当前模型。换模型时可选择独立续写，原记录保留。'
                  : '在这条对话中接着答。发送时共享可用历史和文本附件。'}</p>
              )}
              <div className={'pick-foot' + (multi ? ' multi-foot' : '')}>
                {client && value && <Button disabled={busy || disabled} onClick={() => { change(undefined, undefined); close() }}>
                  跟随客户端模型
                </Button>}
                {groupFrom && (
                  <Button
                    icon={MessagesSquare}
                    disabled={disabled || busy}
                    onClick={() => {
                      close()
                      groupFrom(focused?.id)
                    }}
                  >
                    从此对话建群聊
                  </Button>
                )}
                <Button icon={Gauge} onClick={() => open('details')}>
                  查看用量
                  <span className="spacer" />
                  <ChevronRight size={16} />
                </Button>
              </div>
            </>
          ) : menu.type === 'fork' ? (
            <>
              <div className="cap">
                <Button title="返回模型" icon={ArrowLeft} onClick={() => open('model')} />
                <span className="cut">{displayName(chosen)} {level(menu.effort)}</span>
              </div>
              <p>原端不支持在这里指定模型。独立续写会带上当前对话，后续消息只保存在 Harness。</p>
              <div className="pick-foot">
                <Button disabled={busy} onClick={close}>保留原会话</Button>
                <Button disabled={disabled || busy} onClick={() => pick(chosen, menu.effort)}>
                  使用此模型独立续写
                </Button>
              </div>
            </>
          ) : menu.type === 'level' ? (
            <>
              <div className="cap">
                <Button title="返回模型" icon={ArrowLeft} onClick={() => open('model')} />
                <span className="cut">
                  {multi && currentChoice.name + ' · '}
                  {displayName(chosen)}
                </span>
                <span className="spacer" />
                推理强度
              </div>
              <div className="pick-list">
                {[
                  {
                    value: '',
                    label: 'Default' + (chosen.defaultEffort ? ' · ' + level(chosen.defaultEffort) : ''),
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
                    {o.unverified && <small>需原窗口确认</small>}
                    <span className="spacer" />
                    {currentChoice.id === a.id &&
                      chosen.id === current?.id &&
                      (effort || '') === o.value && <Check size={17} />}
                  </Button>
                ))}
              </div>
            </>
          ) : inspecting ? (
            <ContextPanel
              {...{ context, u, close }}
              details={() => open('speed')}
              dashboard={() => {
                close()
                dashboard()
              }}
            />
          ) : (
            <Usage
              {...{ u, unit, setUnit, rate, setRate }}
              dashboard={
                dashboard
                  ? () => {
                      close()
                      dashboard()
                    }
                  : null
              }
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
    deep = (a.provider || a.id) === 'dsh' && !a.persona,
    code = a.id === 'claude-code',
    linked = !!project
  const direct = local && linked && (codex || agy)
  const current = value || (direct ? (codex ? 'read-only' : 'sandbox') : '')
  const options = [
    ...(!direct
      ? [
          {
            id: '',
            label: code
              ? linked
                ? '只读'
                : '仅对话'
                : codex
                  ? '只读'
                  : agy
                    ? '沙盒'
                    : a.desktop
                      ? a.linkedChat ? 'Gemini' : 'Grok Bot'
                      : a.external
                        ? '外部成员'
                        : deep
                          ? '只读'
                          : '成员默认',
            icon: ShieldCheck,
            detail: code
              ? linked
                ? 'Claude Code 只能在项目内读取和搜索文件。'
                : 'Claude Code 不调用工具。'
                : codex
                  ? '在临时目录中只读运行，限制网络访问。'
                  : agy
                    ? '使用 Antigravity 本机沙盒。'
                    : deep
                      ? linked
                        ? '可读取项目，不允许写入。'
                        : '在临时目录中只读运行。'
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
    ...(local && linked && (deep || agy)
      ? [
          {
            id: 'ask',
            label: '逐项审批',
            icon: ShieldQuestion,
            detail:
              '可以改项目文件和运行命令，每一步都先等你允许。' +
              (agy ? '你在 Antigravity 里设为始终允许的操作不会再问。' : ''),
          },
        ]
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
            detail: '本轮允许本机读写、命令和网络，不启用 Computer Use 插件。',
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
          {(codex || agy) && (
            <p>{a.name} CLI 在本机运行，无需打开桌面窗口。{codex && '此处不启用 Computer Use 桌面插件。'}</p>
          )}
          {direct && images && <p>图片将通过本机模型发送。</p>}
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
