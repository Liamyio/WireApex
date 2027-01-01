// Standalone local runner for the built PWA. Serves only the files in dist, no device bridge.
import { createServer } from 'node:http'
import { readFileSync, readdirSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const root = fileURLToPath(new URL('../dist', import.meta.url))
const open = process.argv.includes('--open')
const lan = process.argv.includes('--lan')
const port = Number(process.env.BWL_PORT || 4173)
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw Error('BWL_PORT 应为 1–65535 之间的整数。')
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}
// A request can only reach the files listed here, never anything else on this computer.
let assets
function index(dir, prefix = '', found = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
    const pathname = prefix + '/' + entry.name
    const path = join(dir, entry.name)
    if (entry.isDirectory()) index(path, pathname, found)
    else if (entry.isFile() && types[extname(entry.name)]) found.set(pathname, path)
  }
  return found
}
function read(pathname) {
  // An update may replace dist while this runs, so what is missing deserves a second look.
  for (const again of [false, true]) {
    try {
      if (again) assets = index(root)
      const file = assets.get(pathname)
      if (file) return { type: types[extname(file)], data: readFileSync(file) }
    } catch (err) {
      if (again && err.code !== 'ENOENT') throw err
    }
  }
}
try {
  assets = index(root)
} catch {
  console.error('找不到 dist 目录。请在工程根目录运行 npm run build。')
  process.exit(1)
}
if (!assets.has('/index.html')) throw Error('未找到 dist/index.html，请检查构建产物。')
const local = 'http://127.0.0.1:' + port + '/'
const server = createServer((req, res) => {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  const path = req.url.split('?')[0]
  try {
    const file = read(path === '/' ? '/index.html' : path)
    if (!file) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, {
      'Content-Type': file.type,
      'Content-Length': file.data.byteLength,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      'Cache-Control': 'no-cache',
    })
    res.end(req.method === 'HEAD' ? undefined : file.data)
  } catch {
    res.writeHead(500).end()
  }
})
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE')
    console.error(
      '端口 ' + port + ' 已占用。若已运行 WireApex，请打开 ' + local + '，或用 BWL_PORT 指定其他端口。',
    )
  else console.error(err.message)
  process.exitCode = 1
})
server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => {
  console.log('\n  WireApex · 极讯   ' + local)
  if (lan) {
    console.log('  已开放局域网访问。以下地址仅在手机与电脑网络互通时有效。')
    for (const list of Object.values(networkInterfaces())) {
      for (const a of list ?? [])
        if (a.family === 'IPv4' && !a.internal) console.log('  http://' + a.address + ':' + port + '/')
    }
  }
  console.log('  按 Ctrl+C 停止本机服务。\n')
  if (open) {
    const [file, args] =
      process.platform === 'darwin'
        ? ['open', [local]]
        : process.platform === 'win32'
          ? ['rundll32.exe', ['url.dll,FileProtocolHandler', local]]
          : ['xdg-open', [local]]
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => console.log('  请在浏览器中打开 ' + local))
    child.unref()
  }
})
