import type { Packet } from '../wire'
import type { Config, Signals, Sink, Transport } from './types'

export function serialAvailable() {
  try {
    return !!(globalThis.isSecureContext && navigator.serial?.requestPort)
  } catch {
    return false
  }
}

const portCode = (value: number) => value.toString(16).toUpperCase().padStart(4, '0')
// USB vendor IDs of common serial adapters. Browsers do not expose the COM or tty name.
const vendors: Record<number, string> = {
  0x1a86: 'CH34x',
  0x10c4: 'CP210x',
  0x0403: 'FTDI',
  0x067b: 'PL2303',
  0x0483: 'STM32',
  0x2341: 'Arduino',
  0x303a: 'ESP32',
}
export function portName({ usbVendorId, usbProductId, bluetoothServiceClassId }: SerialPortInfo) {
  if (usbVendorId !== undefined)
    return `${vendors[usbVendorId] ?? 'USB'} ${portCode(usbVendorId)}:${portCode(usbProductId ?? 0)}`
  return bluetoothServiceClassId ? '蓝牙虚拟串口' : '串口'
}
/** The driver that comes with macOS divides 6 MHz by a whole number for the CH340, so it cannot get
 * near 921600 and others in between. Returns the real rate when it is too far off to work. The page
 * cannot tell whether the driver of the manufacturer is in use instead. */
export function macRate({ usbVendorId, usbProductId }: SerialPortInfo, rate: number) {
  if (usbVendorId !== 0x1a86 || usbProductId !== 0x7523 || rate < 23392) return
  if (!/Mac/.test(navigator.platform)) return
  const real = Math.round(6e6 / Math.ceil(5986800 / rate))
  return Math.abs(real / rate - 1) > 0.03 ? real : undefined
}
// Chrome 159 on macOS crashes as a whole when a packet arrives in the same instant (well below 1 ms)
// as the request to stop reading. Two ways around it, see settle(). All times in ms.
const IN_USE = 500
const WATCH = 20
const NEXT_PACKET = 100
const LONGEST_FILL = 3000
/** Bytes the browser keeps for a page that is busy. At 921600 this lasts for a third of a second. */
const BUFFER = 32768
/** While trying line settings, a short sample is all that counts and the buffer should fill up fast. */
const SAMPLE_BUFFER = 4096
export class WebSerial implements Transport {
  label = 'Web Serial'
  private port?: SerialPort
  private reader?: ReadableStreamDefaultReader<Uint8Array>
  private writer?: WritableStreamDefaultWriter<Uint8Array>
  private readTask?: Promise<void>
  private shutting = false
  private buffer = BUFFER
  private heard = -Infinity
  private packets = 0
  private bytes = 0
  private full = false
  private opened = false
  private operation: Promise<void> = Promise.resolve()
  constructor(
    private options: Config['serial'],
    private sink: Sink,
    private granted?: SerialPort,
    private signals?: Signals | null,
  ) {}
  get device() {
    return this.port
  }

  async connect() {
    if (!serialAvailable())
      throw Error('当前环境不支持 Web Serial，请用桌面 Chrome 或 Edge 打开本机或 HTTPS 地址')
    // Keep requestPort directly in the click gesture. Reuse the same port on every scan step.
    this.port = this.granted ?? (await navigator.serial.requestPort())
    this.label = portName(this.port.getInfo())
    this.port.addEventListener('disconnect', this.onDisconnect)
    this.operation = this.open()
    await this.operation
  }
  private onDisconnect = () => {
    if (!this.shutting) this.sink.lost('串口设备已移除')
  }

  private async open() {
    const port = this.port
    if (!port) throw Error('串口尚未授权')
    this.shutting = this.full = false
    await port.open({ ...this.options, bufferSize: this.buffer })
    this.opened = true
    if (!port.readable || !port.writable) {
      await this.close()
      throw Error('串口读写流不可用')
    }
    // Opening puts both lines back to the driver's default.
    if (this.signals) await this.apply(this.signals)
    this.writer = port.writable.getWriter()
    this.readTask = this.read(port).catch((err) => {
      if (!this.shutting) this.sink.lost(err instanceof Error ? err.message : '串口读取失败')
    })
  }
  private async read(port: SerialPort) {
    while (!this.shutting && port.readable) {
      const reader = port.readable.getReader()
      this.reader = reader
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          this.heard = performance.now()
          this.packets++
          this.bytes += value.length
          if (this.full) return
          if (value.length && !this.shutting) this.sink.receive(value)
        }
        if (!this.shutting) this.sink.lost('串口读取已结束')
        return
      } catch (err) {
        if (this.shutting) return
        // Parity/framing errors can replace the readable stream, especially when scanning.
        if (port.readable && !port.readable.locked) {
          reader.releaseLock()
          this.reader = undefined
          continue
        }
        this.sink.lost(err instanceof Error ? `串口读取中断 · ${err.message}` : '串口读取中断')
        return
      }
    }
  }
  async write({ data }: Packet) {
    if (!this.writer || this.shutting) throw Error('串口未连接')
    await this.writer.write(data)
  }
  /** Waits until it is safe to stop reading. */
  private async settle() {
    // Timers are too coarse here, so messages keep the page awake. They also tell whether it was free
    // when a packet came in. If not, the packet may be old and the next one just arriving.
    const { port1, port2 } = new MessageChannel()
    const start = performance.now()
    let awake = start
    let seen = 0
    let passed = 0
    this.packets = this.bytes = 0
    await new Promise<void>((done) => {
      port1.onmessage = () => {
        const prompt = this.packets > seen && this.heard - awake < 1
        seen = this.packets
        awake = performance.now()
        passed = awake - start
        if (passed > NEXT_PACKET || (passed > WATCH && (prompt || seen > passed))) done()
        else port2.postMessage(0)
      }
      port2.postMessage(0)
    })
    port1.close()
    // A packet has just come in and the next one takes a while.
    if (seen <= passed) return
    // At a wrong rate every single byte can be a packet, up to 17 in 1 ms. Once the buffer of the
    // browser is full, it no longer waits for data, and stopping is safe.
    const fill = this.buffer / (this.bytes / passed)
    if (fill > LONGEST_FILL) return
    this.full = true
    await new Promise((done) => setTimeout(done, fill * 1.3 + 30))
  }
  private async close() {
    this.shutting = true
    if (performance.now() - this.heard < IN_USE) await this.settle()
    this.heard = -Infinity
    const reader = this.reader
    // A pending read must settle before releasing either lock. Unplug can reject cancel.
    try {
      await reader?.cancel()
    } catch {
      /* already disconnected */
    }
    await this.readTask?.catch(() => undefined)
    reader?.releaseLock()
    this.reader = undefined
    this.readTask = undefined
    this.writer?.releaseLock()
    this.writer = undefined
    if (this.opened) {
      this.opened = false
      await this.port?.close()
    }
  }
  private async apply({ dtr, rts }: Signals) {
    // With hardware flow control the driver itself switches RTS.
    await this.port!.setSignals(
      this.options.flowControl === 'hardware'
        ? { dataTerminalReady: dtr }
        : { dataTerminalReady: dtr, requestToSend: rts },
    )
  }
  setSignals(signals: Signals) {
    const task = this.operation
      .catch(() => undefined)
      .then(async () => {
        if (!this.opened) throw Error('串口未连接')
        await this.apply(signals)
        this.signals = signals
      })
    // A failed switch must not count as a failed open.
    this.operation = task.catch(() => undefined)
    return task
  }
  setBaud(baudRate: number, sample = false) {
    return this.change({ baudRate }, sample)
  }
  setLine(line: Pick<Config['serial'], 'baudRate' | 'parity'>) {
    return this.change(line, true)
  }
  private change(line: Partial<Config['serial']>, sample: boolean) {
    this.operation = this.operation
      .catch(() => undefined)
      .then(async () => {
        await this.close()
        this.options = { ...this.options, ...line }
        this.buffer = sample ? SAMPLE_BUFFER : BUFFER
        await this.open()
      })
    return this.operation
  }
  async disconnect() {
    this.port?.removeEventListener('disconnect', this.onDisconnect)
    this.operation = this.operation.catch(() => undefined).then(() => this.close())
    await this.operation
    this.port = undefined
  }
}
