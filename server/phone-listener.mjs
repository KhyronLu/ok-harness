import { createServer } from 'node:https'
import { createServer as createLocalServer } from 'node:http'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { check, secret, hash } from './store.mjs'

const privateIPv4 = (ip) => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
export function addresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, items]) =>
    items
      .filter(
        (v) =>
          !v.internal &&
          privateIPv4(v.address) &&
          !/^(utun|tun|tap|docker|bridge|tailscale|wg|veth)/i.test(name),
      )
      .map((v) => ({ name, address: v.address, mask: v.netmask })),
  )
}
function subnet(ip, mask) {
  return ip
    .split('.')
    .map((n, i) => Number(n) & Number(mask.split('.')[i]))
    .join('.')
}
function certificate(s, ip) {
  const existing = s.get('lan-cert')
  if (existing?.ip === ip && Date.parse(new X509Certificate(existing.cert).validTo) > Date.now() + 86400000)
    return existing
  const d = mkdtempSync(join(tmpdir(), 'okh-phone-'))
  try {
    writeFileSync(
      join(d, 'config'),
      '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=OK Harness\n[ext]\nsubjectAltName=IP:' +
        ip +
        '\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n',
    )
    execFileSync(
      '/usr/bin/openssl',
      [
        'req',
        '-new',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '180',
        '-config',
        'config',
        '-keyout',
        'key',
        '-out',
        'cert',
      ],
      { cwd: d, stdio: 'ignore', timeout: 10000 },
    )
    return s.set('lan-cert', {
      ip,
      key: readFileSync(join(d, 'key'), 'utf8'),
      cert: readFileSync(join(d, 'cert'), 'utf8'),
    })
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
}
const staticTypes = {
  '/phone/': 'text/html; charset=utf-8',
  '/phone/sw.js': 'text/javascript',
  '/phone/manifest.webmanifest': 'application/manifest+json',
  '/phone/icon.png': 'image/png',
}
export function phoneListener(
  s,
  dist,
  api,
  { interfaces = addresses, port = 43129, domain = process.env.OKH_PHONE_HOST } = {},
) {
  let server, info
  function stop() {
    info = null
    server?.close()
    server?.closeAllConnections()
    server = null
  }
  async function start(ip) {
    check(!server, '请先关闭上次连接')
    // A future, explicitly configured HTTPS reverse proxy may only reach this
    // restricted listener over loopback. Never forward the desktop or MCP port.
    const relay = ip === 'relay' && domain && /^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$/.test(domain)
    const net = relay
      ? { address: '127.0.0.1', mask: '255.255.255.255' }
      : interfaces().find((a) => a.address === ip)
    check(net, '请选择当前局域网地址')
    const tls = relay ? null : certificate(s, ip)
    const instance = relay
      ? createLocalServer()
      : createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' })
    server = instance
    instance.headersTimeout = 10000
    instance.requestTimeout = 20000
    instance.setTimeout(35000, (socket) => socket.destroy())
    instance.on('connection', (socket) => {
      const remote = socket.remoteAddress
      if (!isIPv4(remote) || subnet(remote, net.mask) !== subnet(net.address, net.mask)) socket.destroy()
    })
    instance.on('request', async (req, res) => {
      const send = (code, data) => {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      )
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      try {
        const { host, relay } = info || {}
        check(host && server === instance && req.headers.host === host, '地址不匹配', 403)
        const path = req.url
        if (req.method === 'GET') {
          const type = Object.hasOwn(staticTypes, path)
            ? staticTypes[path]
            : /^\/assets\/[\w-]+\.(js|css)$/.test(path)
              ? path.endsWith('.js')
                ? 'text/javascript'
                : 'text/css'
              : null
          check(type, '未找到', 404)
          const body = readFileSync(join(dist, path === '/phone/' ? 'index.html' : path))
          res.writeHead(200, { 'Content-Type': type })
          return res.end(body)
        }
        check(
          req.method === 'POST' &&
            /^\/phone\/api\/[a-z]+$/.test(path) &&
            req.headers.origin === 'https://' + host &&
            req.headers['x-okh'] === '1' &&
            req.headers['content-type'] === 'application/json',
          '不支持此请求',
          403,
        )
        const bytes = []
        let n = 0
        for await (const chunk of req) {
          n += chunk.length
          check(n <= 36000, '请求过长', 413)
          bytes.push(chunk)
        }
        const a = JSON.parse(Buffer.concat(bytes))
        const token = req.headers.cookie?.match(/(?:^|; *)__Host-okhp=([\w-]{43})(?:;|$)/)?.[1]
        check(server === instance && a && typeof a === 'object', '连接已关闭', 403)
        const op = path.slice('/phone/api/'.length)
        const key = op === 'pair' ? secret() : token
        check(key, '请使用 Mac 配对', 401)
        const data = await api(op, a, hash(key), host, relay)
        check(server === instance, '连接已关闭', 403)
        if (op === 'pair' || op === 'leave')
          res.setHeader(
            'Set-Cookie',
            '__Host-okhp=' +
              (op === 'pair' ? key : '') +
              '; Secure; HttpOnly; Path=/; SameSite=Strict; Max-Age=' +
              (op === 'pair' ? 2592000 : 0),
          )
        send(200, data)
      } catch (err) {
        send(err.status || 400, { error: err.status ? err.message : '连接失败，请稍后重试' })
      }
    })
    try {
      await new Promise((resolve, reject) =>
        instance.once('error', reject).listen(port, net.address, resolve),
      )
      check(server === instance, '连接已关闭')
      info = {
        host: relay ? domain : ip + ':' + instance.address().port,
        relay: !!relay,
        fingerprint: tls ? new X509Certificate(tls.cert).fingerprint256 : null,
      }
    } catch {
      if (server === instance) stop()
      check(false, '手机端口不可用，请检查地址和 43129 端口', 409)
    }
  }
  return {
    get port() {
      return server?.address()?.port
    },
    get info() {
      return info
    },
    start,
    stop,
    options: () => ({ interfaces: interfaces(), relay: domain || null }),
  }
}
