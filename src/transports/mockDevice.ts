import { BRAND } from '../brand'
import { textEncoder } from '../wire'
import type { Packet } from '../wire'
import { MockShell } from './mockShell'
import type { MockConfig, Signals, Sink, Transport } from './types'

type VirtualReply = (data: Uint8Array, corrupt: boolean) => Promise<Uint8Array<ArrayBuffer> | undefined>

export function synth(t: number, format: MockConfig['format']) {
  const tau = Math.PI * 2
  const values = [
    60 + 26 * Math.sin(t * tau * 0.67 + 0.35) + 4.5 * Math.sin(t * tau * 1.34),
    48 + 21 * Math.sin(t * tau * 0.41 + 2) + 5 * Math.cos(t * tau * 1.25),
    27 + 12 * Math.sin(t * tau * 0.92 - 0.62) + 3 * Math.cos(t * tau * 2.76),
  ].map((a) => a.toFixed(2))
  return (format === 'kv' ? values.map((v, i) => `CH${i + 1}:${v}`).join(', ') : values.join(',')) + '\r\n'
}

export class MockDevice implements Transport {
  private id = 0
  private clock?: ReturnType<typeof setInterval>
  private active = false
  private epoch = 0
  private random = 17
  private corruptNext = false
  private shell?: MockShell
  private inReset = false
  constructor(
    private config: MockConfig,
    private baud: number,
    private sink: Sink,
    private respond: VirtualReply,
    private parity: ParityType = 'none',
  ) {}
  get label() {
    return { wave: 'Mock · 波形发生器', modbus: 'Mock · Modbus RTU', shell: 'Mock · 命令行设备' }[
      this.config.mode
    ]
  }
  get mismatch() {
    return this.config.deviceBaud !== this.baud || this.parity !== 'none'
  }
  private noise(size: number) {
    return Uint8Array.from({ length: size }, () => {
      this.random = (Math.imul(this.random, 1664525) + 1013904223) >>> 0
      return this.random >>> 24
    })
  }
  private run() {
    clearInterval(this.clock)
    this.shell?.stop()
    this.shell = undefined
    if (this.config.mode === 'shell' && this.active) {
      this.shell = new MockShell((bytes) =>
        this.sink.receive(this.mismatch ? this.noise(bytes.length) : bytes),
      )
      this.shell.boot()
    }
    if (this.config.mode !== 'wave' || !this.active) return
    const emit = () => {
      const row = textEncoder.encode(synth((performance.now() - this.epoch) / 1000, this.config.format))
      this.sink.receive(this.mismatch ? this.noise(row.length) : row)
    }
    this.clock = setInterval(emit, 1000 / this.config.hz)
    emit()
  }
  async connect() {
    this.active = true
    this.epoch = performance.now()
    this.run()
  }
  configure(config: MockConfig) {
    this.id++
    this.corruptNext = false
    this.config = config
    this.run()
  }
  async setBaud(rate: number) {
    this.id++
    this.baud = rate
  }
  async setLine(line: { baudRate: number; parity: ParityType }) {
    this.parity = line.parity
    await this.setBaud(line.baudRate)
  }
  /** Wired like an ESP board: RTS alone holds it in reset. */
  async setSignals({ dtr, rts }: Signals) {
    const held = rts && !dtr
    if (this.inReset && !held) this.shell?.boot()
    else if (held) this.shell?.stop()
    this.inReset = held
  }
  corrupt() {
    this.corruptNext = true
  }
  async write({ data }: Packet) {
    if (!this.active) throw Error('虚拟设备已断开')
    const { shell } = this
    if (shell && !this.mismatch) {
      // The answer comes after the command has gone out, as with a real device.
      setTimeout(() => {
        if (shell === this.shell && this.active) shell.feed(data)
      }, 12)
      return
    }
    const generation = this.id
    const corrupt = this.corruptNext
    this.corruptNext = false
    let response: Uint8Array | undefined
    if (this.mismatch) response = this.noise(12)
    else if (this.config.mode === 'modbus') response = await this.respond(data, corrupt)
    else {
      const text = new TextDecoder().decode(data).trim().toUpperCase()
      if (text === 'AT+VER?') response = textEncoder.encode(`${BRAND} Mock 1.0\r\nOK\r\n`)
      else if (text === 'AT') response = textEncoder.encode('OK\r\n')
      else response = data.slice()
    }
    if (!response) return
    const bytes = response
    setTimeout(() => {
      if (generation === this.id && this.active) this.sink.receive(bytes)
    }, 12)
  }
  async disconnect() {
    this.active = false
    this.id++
    this.shell?.stop()
    clearInterval(this.clock)
  }
}
