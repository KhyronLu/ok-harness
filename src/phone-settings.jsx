import React, { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Check, QrCode, Smartphone, X, ScanLine, Wifi } from 'lucide-react'
import { api, Button } from './common'
import './phone.css'

export function PhoneSettings({ id }) {
  const [info, set] = useState(),
    [error, fail] = useState(''),
    [busy, work] = useState(false)
  const [address, choose] = useState(''),
    [write, allow] = useState(false),
    [qr, show] = useState(null),
    [hint, say] = useState('')
  const status = () => api('phone', { action: 'status', room: id })
  useEffect(() => {
    if (busy) return
    let active = true,
      timer
    async function update() {
      try {
        const next = await status()
        if (!active) return
        set(next)
        if (qr && (next.pending || qr.expires < Date.now())) show(null)
      } catch (e) {
        if (active) fail(e.message)
      }
      if (active) timer = setTimeout(update, 1800)
    }
    update()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [id, qr, busy])
  useEffect(
    () => () => {
      api('phone', { action: 'cancel', room: id }).catch(() => {})
    },
    [id],
  )
  const act = async (action, extra = {}) => {
    fail('')
    say('')
    work(true)
    try {
      const result = await api('phone', { action, room: id, write, ...extra })
      if (action === 'invite') show(result)
      else if (result.outcome)
        say(
          result.outcome === 'running'
            ? '已识别原窗口和停止按钮'
            : action === 'access'
              ? '辅助功能已授权'
              : '已识别原对话输入框',
        )
      else {
        show(null)
        set(result)
        if (action === 'approve' || action === 'share') say('已授权，手机可打开这条对话')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      work(false)
    }
  }
  const { server, room, interfaces = [], devices = [], pending, relay } = info || {}
  const selected = address || interfaces[0]?.address || (relay ? 'relay' : '')
  return (
    <section className="phone-settings">
      {room ? (
        <>
          <b className="cut">{room.topic}</b>
          <small>
            {room.group
              ? '团队执行进度会实时同步到手机。当前仅支持查看，补充说明和停止任务请在 Mac 的原群聊中操作。'
              : room.viewOnly
              ? info.reason || '此原会话在手机上仅可查看，请在 Mac 上续写。'
              : room.directCodex
              ? '使用 Mac 上已有的 Codex 本地服务，无需辅助功能。手机发送的任务只读，回复中不能补充指令。'
              : room.route === 'native'
              ? '跟随原客户端。发言和停止需保持 Mac 已解锁，原窗口显示此对话，并允许辅助功能。'
                : '手机操作保存在当前 Harness 对话，运行时的补充会排在本轮之后。'}
          </small>
        </>
      ) : (
        <small>{info?.reason || '正在读取连接状态…'}</small>
      )}
      {!!info && !server && (
        <>
          <label>
            连接地址
            <select value={selected} onChange={(e) => choose(e.target.value)}>
              {interfaces.map((i) => (
                <option key={i.address} value={i.address}>
                  {i.address} · {i.name}
                </option>
              ))}
              {relay && <option value="relay">{relay} · 已配置的中继</option>}
              {!selected && <option value="">未检测到局域网</option>}
            </select>
          </label>
          <small>仅在可信 Wi-Fi 下开启。手机和 Mac 要在同一网络。关闭连接或重启服务后停止监听。</small>
          <Button
            className="primary"
            icon={Wifi}
            disabled={busy || !selected}
            onClick={() => act('start', { address: selected })}
          >
            开启手机连接
          </Button>
        </>
      )}
      {server && (
        <>
          <div className="row">
            <span className="cut">
              {server.relay ? 'HTTPS 中继' : '局域网'} · {server.host}
            </span>
            <Button disabled={busy} onClick={() => act('stop')}>
              关闭连接
            </Button>
          </div>
          {server.fingerprint && (
            <details>
              <summary>核对本机证书</summary>
              <small>
                首次访问使用本机自签名证书。请在可信网络核对地址和 SHA-256 指纹，信息不一致时请取消。
              </small>
              <code>{server.fingerprint}</code>
            </details>
          )}
          {pending ? (
            <div className="phone-confirm">
              <b>确认手机上的核对码</b>
              <strong>{pending.code}</strong>
              <p>
                {pending.room.topic} · {pending.room.write ? '可发言和停止' : '仅查看'}
              </p>
              <div className="row">
                <Button onClick={() => act('cancel')}>拒绝</Button>
                <Button
                  className="primary"
                  icon={Check}
                  disabled={busy || pending.room.id !== id}
                  onClick={() => act('approve', { code: pending.code })}
                >
                  一致，允许配对
                </Button>
              </div>
            </div>
          ) : qr ? (
            <div className="phone-confirm">
              <QRCodeSVG value={qr.url} size={210} level="M" marginSize={4} title="扫码配对本机" />
              <span>用手机相机扫码 · 5 分钟内有效一次</span>
              <small>仅限本人的设备。{write && !room?.viewOnly ? '可发言和停止任务' : '仅可查看'}，授权 30 天。</small>
              <Button icon={X} onClick={() => act('cancel')}>
                取消配对
              </Button>
            </div>
          ) : (
            room && (
              <>
                {!room.group && !room.viewOnly && (
                  <label className="check">
                    <input type="checkbox" checked={write} onChange={(e) => allow(e.target.checked)} />
                    {room.directCodex
                      ? '允许手机在空闲时发言、停止本机 Harness 发起的当前任务'
                      : '允许手机在此对话发言、补充指令和停止任务'}
                  </label>
                )}
                {write && !room.viewOnly && !room.directCodex && room.route === 'native' && (
                  <>
                    <small>手机指令沿用原客户端的当前权限，可能修改项目。只授权给自己的手机。</small>
                    <div className="row">
                      <Button disabled={busy} onClick={() => act('access')}>
                        辅助功能授权
                      </Button>
                      <Button disabled={busy} icon={ScanLine} onClick={() => act('probe')}>
                        检测原窗口
                      </Button>
                    </div>
                  </>
                )}
                <Button className="primary" disabled={busy} icon={QrCode} onClick={() => act('invite')}>
                  生成配对二维码
                </Button>
              </>
            )
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {hint && <small role="status">{hint}</small>}
      {devices.length > 0 && <b>已配对设备</b>}
      {devices.map((d) => (
        <div key={d.id} className="phone-device">
          <div className="row">
            <Smartphone size={16} />
            <b>手机 · {d.id.slice(0, 6)}</b>
            <Button disabled={busy} onClick={() => act('revoke', { device: d.id })}>
              撤销
            </Button>
          </div>
          {d.rooms.map((g) => (
            <small className="cut" key={g.id}>
              {g.write ? '可操作' : '仅查看'} · {g.topic}
            </small>
          ))}
          {server && room && !pending && !qr && (
            <Button disabled={busy} onClick={() => act('share', { device: d.id })}>
              {d.rooms.some((g) => g.id === id) ? '更新本对话权限' : '添加当前对话'}
            </Button>
          )}
        </div>
      ))}
    </section>
  )
}
