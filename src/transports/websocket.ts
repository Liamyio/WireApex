import { textEncoder } from '../wire'
import type { Packet } from '../wire'
import type { Sink, Transport } from './types'

export function socketURL(value: string) {
  let endpoint: URL
  try {
    endpoint = new URL(value)
  } catch {
    throw Error('请输入完整的 ws:// 或 wss:// 地址')
  }
  if (
    !['ws:', 'wss:'].includes(endpoint.protocol) ||
    endpoint.hash ||
    endpoint.username ||
    endpoint.password
  ) {
    throw Error('请使用 ws:// 或 wss:// 地址，不能包含用户名、密码或锚点')
  }
  return endpoint
}

export class SocketTransport implements Transport {
  label = 'WebSocket'
  private socket?: WebSocket
  private cancel?: () => void
  constructor(
    private url: string,
    private sink: Sink,
  ) {}
  async connect() {
    const endpoint = socketURL(this.url)
    this.label = endpoint.origin + endpoint.pathname
    const tip =
      location.protocol === 'https:' && endpoint.protocol === 'ws:'
        ? '浏览器可能限制明文连接，请检查局域网权限或改用 wss://'
        : '请检查地址、网络、证书与设备服务'
    await new Promise<void>((resolve, reject) => {
      let ws: WebSocket
      try {
        ws = new WebSocket(endpoint)
      } catch {
        reject(Error(tip))
        return
      }
      this.socket = ws
      ws.binaryType = 'arraybuffer'
      let opened = false
      const timeout = setTimeout(() => {
        reject(Error('WebSocket 连接超时 · ' + tip))
        ws.close()
      }, 8000)
      this.cancel = () => {
        clearTimeout(timeout)
        reject(Error('已取消连接'))
      }
      ws.onopen = () => {
        clearTimeout(timeout)
        this.cancel = undefined
        opened = true
        resolve()
      }
      ws.onerror = () => {
        clearTimeout(timeout)
        if (!opened) reject(Error('WebSocket 连接失败 · ' + tip))
      }
      ws.onclose = (e) => {
        clearTimeout(timeout)
        if (opened) this.sink.lost(`WebSocket 已断开 · ${e.code}`)
        else reject(Error('WebSocket 连接未建立 · ' + tip))
      }
      ws.onmessage = (e) => {
        const data = typeof e.data === 'string' ? textEncoder.encode(e.data) : new Uint8Array(e.data)
        if (data.length) this.sink.receive(data, typeof e.data === 'string')
      }
    })
  }
  async write(packet: Packet) {
    if (this.socket?.readyState !== WebSocket.OPEN) throw Error('WebSocket 未连接')
    if (this.socket.bufferedAmount > 1024 * 1024) throw Error('网络发送积压超过 1 MiB，请降低频率')
    this.socket.send(packet.format === 'text' ? new TextDecoder().decode(packet.data) : packet.data)
  }
  async disconnect() {
    this.cancel?.()
    this.cancel = undefined
    if (this.socket) {
      this.socket.onopen = this.socket.onmessage = this.socket.onerror = this.socket.onclose = null
      this.socket.close()
      this.socket = undefined
    }
  }
}
