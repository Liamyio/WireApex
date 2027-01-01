import {
  defaults,
  type Config,
  type Kind,
  type Signals,
  type Sink,
  type Transport,
} from '../transports/types'
import { MockDevice } from '../transports/mockDevice'
import { WebSerial } from '../transports/webSerial'
import { SocketTransport } from '../transports/websocket'
import { hex, joinBytes, uint, type Command } from '../protocols/raw'
import { containsWrite, validateRequest, type Request } from '../protocols/modbusRtu'
import type { LogEntry, Output } from '../workers/messages'
import type { Packet } from '../wire'
import { legible, patternBytes, type BaudResult, type Match } from './scanner/baud'
import { scanPlan, type Reply, type ScanRange } from './scanner/slaves'
import { Engine } from './engine'
import { checkFind, findLines, lineText, pace, replyTimeout } from './scanner/find'
import type { FindPlan, FindState, Hit, Line } from './scanner/find'
import { compileRule, matchesRule, type ReplyRule } from '../protocols/autoReply'
import { compileStep, copyToSkip, type Step } from '../protocols/sequence'
import {
  checkMonitor,
  monitorRequests,
  plotted,
  plotValues,
  type MonitorPlan,
  type Point,
  type WatchState,
} from './monitor'
import { PortList } from './ports'
import { ReadLog, type ReadSource } from './readLog'
import { Recorder } from './recorder'
import { encodeText, type Encoding } from '../protocols/encoding'
import { decodeAgain } from '../workers/rowText'
import { delay, errorMessage, Store, within } from './store'

type Job =
  | 'console'
  | 'baud'
  | 'find'
  | 'reply'
  | 'watch'
  | 'ids'
  | 'loop'
  | 'steps'
  | 'poll'
  | 'once'
  | 'rate'
  | 'send'
export interface Confirmation {
  title: string
  target: string
  detail: string
  frames: string[]
  /** The frames are readable text, not HEX. */
  plain?: boolean
  action?: string
}
/** Raw bytes for the command line. `null` clears it. */
export type RawListener = (chunk: { data: Uint8Array; utf8: boolean } | null) => void
export interface BaudPlan {
  rates: number[]
  duration: number
  active?: { command: Command; match: Match }
}
type Answer = Extract<Output, { type: 'answer' }>
/** A request that is over, while the device's own answer may still arrive. */
interface Pending {
  token: number
  request: Request
  /** Missing when the user stopped the request. */
  reply?: Reply
  /** Nothing has come so far. Otherwise it is a reply to 06 that may have been our own echo. */
  silent: boolean
  start: number
  until: number
  /** The silent interval that follows an answer. */
  gap: number
  over: Promise<void>
  end: () => void
}
type Status = 'offline' | 'opening' | 'online' | 'closing' | 'waiting'
/** Progress of the current or last run of the command sequence. */
export interface SequenceState {
  /** Counts from 1. */
  at: number
  total: number
  /** By step id. */
  results: Record<string, { ok: boolean; ms: number }>
}
export interface PollState {
  count: number
  failures: number
  /** When the last read ended. */
  time: number
}
export interface SessionState {
  config: Config
  encoding: Encoding
  status: Status
  label: string
  started: number
  job: Job | null
  paused: boolean
  alert: 'crcError' | 'timeout' | null
  notice: { text: string; error: boolean } | null
  confirmation: Confirmation | null
  baudResults: BaudResult[]
  baudStep: number
  baudTotal: number
  baudActive: boolean
  testing: number
  stations: Reply[]
  scanTotal: number
  currentId: number
  last: Reply | null
  /** Registers that were just written are being read back. */
  checking: boolean
  /** Progress of the current or last timed reading. */
  poll: PollState | null
  /** The station whose last reply came after the timeout, and how long it took. */
  slow: { id: number; ms: number } | null
  /** Automatic replies sent per rule id in this run. */
  replied: Record<string, number>
  sequence: SequenceState | null
  /** Keys go straight to the device. */
  typing: boolean
  /** What was last set on the control lines. Browsers cannot read them back. */
  signals: Signals | null
  watch: WatchState | null
  /** Kept after connecting to a result, so the list can be reopened. */
  find: FindState | null
  foundId: number | null
}
const blank = {
  started: 0,
  label: '',
  job: null,
  paused: false,
  alert: null,
  confirmation: null,
  baudResults: [],
  baudStep: 0,
  baudTotal: 0,
  baudActive: false,
  testing: 0,
  stations: [],
  scanTotal: 0,
  currentId: 0,
  last: null,
  checking: false,
  poll: null,
  slow: null,
  replied: {},
  sequence: null,
  watch: null,
  typing: false,
  signals: null,
}
// Well above a device polling every 20 ms. Beyond it, two sides are most likely answering each other.
const MAX_REPLIES = 120
const REPLY_WINDOW = 2000
// A connection this short does not reset the pause between two attempts. Opening may restart a board.
const RAW_LIMIT = 128 * 1024
const MAX_PASTE = 64 * 1024
const RESET_PULSE = 200
const BOTH_OFF = 50
const STABLE = 10000
const MAX_RETRY = 10000
const MAX_STRAY = 512
// How long after sending a late reply is waited for. A station that did not answer at all the last
// time gets less, so that a missing device does not slow down everything.
const LATE = 3000
const LATE_MUTE = 1000
// A device may need a moment to take over what was written.
const STORE_TIME = 100
// The rest of an answer ends with a pause. A device that never pauses holds a step up only shortly.
const ANSWER_GAP = 50
const ANSWER_REST = 500
const readers: Partial<Record<Job, ReadSource>> = { once: 'once', poll: 'poll', watch: 'watch' }
const OPEN_STUCK = '打开超时，已跳过'
export const MAX_ROWS = 2000
export const MAX_LOG_BYTES = 512 * 1024
export const connected = (s: SessionState) => s.status === 'online'
const brief = (text: string) => (text.length > 40 ? text.slice(0, 40) + '…' : text)

export class Session {
  readonly state = new Store<SessionState>({
    config: defaults,
    encoding: 'utf-8',
    status: 'offline',
    notice: null,
    find: null,
    foundId: null,
    ...blank,
  })
  readonly logs = new Store<LogEntry[]>([])
  readonly engine: Engine
  readonly ports = new PortList(() => this.state.read().status === 'offline')
  readonly recorder = new Recorder((message) => this.notify(message, true))
  readonly reads = new ReadLog(() => this.notify('读取记录快满了，存满后会从最早的开始删除，请先导出', true))
  readonly totals = { tx: 0, rx: 0 }
  /** Connect again after a loss. Nothing that sends is started again. */
  autoReconnect = true
  /** Ask before the page is closed while there are records that were not exported. */
  remind = true
  /** Set once the user has agreed to lose them. */
  leaving = false
  /** The newest received row that no file has, and the newest one that was exported or cleared. */
  private newestRow = 0
  private savedRow = 0
  private recovery?: AbortController
  private raw: { data: Uint8Array; utf8: boolean }[] = []
  private rawBytes = 0
  private rawListener?: RawListener
  private consoleFor = ''
  private keys: Promise<void> = Promise.resolve()
  private failures = 0
  private picked?: SerialPort
  private resetting = false
  private port?: Transport
  private abort?: AbortController
  private resolveDecision?: (allowed: boolean) => void
  private matched?: (token: number, index: number, echoing: boolean) => void
  private waiting?: (reply: Answer) => void
  private stray?: { chunks: Uint8Array[]; size: number }
  /** When something was last received. */
  private heard = 0
  private token = 0
  private pending: Pending[] = []
  /** Stations whose last request was not even answered late. */
  private mute = new Set<number>()
  /** How long the reading that runs now waits for each reply. */
  private timeout = 0
  /** Whether the line returns what is sent. Unknown until a reply has shown it. */
  private echo?: boolean
  private drop = false
  private notifyTimer = 0
  private alertTimer = 0
  private logBytes = 0
  private deadline = 0

  constructor() {
    this.engine = new Engine(
      (event, cleared) => {
        if (event.type === 'answer') {
          if (event.token === this.token && this.waiting) this.waiting(event)
          else this.settle(event)
          return
        }
        if (event.type === 'matched') return this.matched?.(event.token, event.index, event.echoing)
        this.recorder.push(event.rows)
        if (cleared) return
        // Modbus frames are kept by the read log. A simulated device is only for practice.
        if (this.state.read().config.kind !== 'mock' && !this.recorder.state.read().active)
          for (const row of event.rows) if (row.dir === 'RX' && row.stream) this.newestRow = row.id
        const entries = this.logs.read().concat(event.rows)
        for (const row of event.rows) this.logBytes += row.size
        let first = 0
        while (entries.length - first > MAX_ROWS || this.logBytes > MAX_LOG_BYTES) {
          this.logBytes -= entries[first++].size
        }
        this.logs.set(first ? entries.slice(first) : entries)
      },
      (message) => {
        this.notify(message, true)
        void this.disconnect()
      },
    )
  }

  notify(text: string, error = false) {
    clearTimeout(this.notifyTimer)
    this.state.patch({ notice: { text, error } })
    this.notifyTimer = window.setTimeout(() => this.state.patch({ notice: null }), error ? 5500 : 3200)
  }
  private alert(alert: SessionState['alert']) {
    clearTimeout(this.alertTimer)
    this.state.patch({ alert })
    if (alert) this.alertTimer = window.setTimeout(() => this.state.patch({ alert: null }), 3600)
  }
  private alertFor({ result }: Reply) {
    this.alert(result.kind === 'crc' ? 'crcError' : result.kind === 'timeout' ? 'timeout' : null)
  }
  private mark(text: string) {
    this.engine.send({ type: 'mark', text, time: Date.now() })
  }
  setEncoding(encoding: Encoding) {
    if (encoding === this.state.read().encoding) return
    this.engine.send({ type: 'encoding', encoding })
    this.state.patch({ encoding })
    this.logs.set(decodeAgain(this.logs.read(), encoding))
  }
  /** Closing the page now would lose something. */
  get unsaved() {
    return this.recorder.state.read().active || this.reads.unsaved || this.newestRow > this.savedRow
  }
  get asksBeforeClosing() {
    return !this.leaving && this.unsaved && (this.remind || this.recorder.state.read().active)
  }
  logsExported() {
    this.savedRow = this.newestRow
  }
  clearLogs() {
    this.logsExported()
    this.engine.send({ type: 'clear' })
    this.logBytes = this.rawBytes = 0
    this.raw = []
    this.rawListener?.(null)
    this.logs.set([])
  }
  clearWaves() {
    this.engine.send({ type: 'resetWave' })
    this.state.patch({ paused: false })
  }
  configure(config: Config) {
    const s = this.state.read()
    if (s.status === 'offline') this.state.patch({ config })
    else if (connected(s) && !s.job && this.port instanceof MockDevice && config.kind === 'mock') {
      if (config.mock.mode !== s.config.mock.mode || config.mock.format !== s.config.mock.format) {
        this.clearWaves()
        this.state.patch({ last: null, poll: null, stations: [], scanTotal: 0, watch: null })
      }
      this.port.configure(config.mock)
      this.alert(this.port.mismatch && config.mock.mode !== 'modbus' ? 'crcError' : null)
      this.state.patch({ config, label: this.port.label })
    }
  }
  async switchKind(kind: Kind) {
    const s = this.state.read()
    if (kind === s.config.kind || s.job || s.status === 'opening' || s.status === 'closing') return
    if (s.status !== 'offline') await this.disconnect()
    this.state.patch({ ...blank, find: null, foundId: null, config: { ...s.config, kind } })
    this.clearLogs()
    this.clearWaves()
    this.totals.rx = this.totals.tx = 0
  }
  async connect() {
    const { config, status } = this.state.read()
    if (status !== 'offline') return
    this.state.patch({ ...blank, status: 'opening', notice: null })
    this.drop = false
    this.newLine()
    this.failures = 0
    this.clearLogs()
    this.engine.send({ type: 'reset' })
    this.totals.rx = this.totals.tx = 0
    const port = this.create(this.ports.get(this.ports.state.read().selected))
    this.port = port
    try {
      await port.connect()
      if (port !== this.port) {
        await port.disconnect()
        return
      }
      this.opened(port)
      if (this.recorder.state.read().active) this.mark('已连接')
      if (port instanceof MockDevice && port.mismatch && config.mock.mode !== 'modbus') this.alert('crcError')
    } catch (err) {
      if (port !== this.port) return
      this.notify(errorMessage(err), true)
      await this.disconnect()
    }
  }
  private create(granted?: SerialPort, signals?: Signals | null): Transport {
    const { config } = this.state.read()
    const sink: Sink = {
      receive: (bytes, textMessage) => {
        if (this.drop || this.port !== port) return
        this.totals.rx += bytes.byteLength
        this.heard = performance.now()
        this.keepRaw(bytes, !!textMessage)
        this.engine.bytes('RX', bytes, Date.now(), textMessage)
      },
      lost: (message) => {
        if (this.port !== port) return
        const source = readers[this.state.read().job ?? 'send']
        if (source) this.noteRead(source, message)
        if (this.autoReconnect && connected(this.state.read())) return void this.recover(message)
        this.notify(message, true)
        void this.disconnect()
      },
    }
    const port: Transport =
      config.kind === 'mock'
        ? new MockDevice(config.mock, config.serial.baudRate, sink, (data, corrupt) =>
            this.engine.call('simulate', { data, corrupt }),
          )
        : config.kind === 'serial'
          ? new WebSerial(config.serial, sink, granted, signals)
          : new SocketTransport(config.url, sink)
    return port
  }
  /** The worker takes over the received buffer, so the command line needs its own copy. */
  private keepRaw(bytes: Uint8Array, utf8: boolean) {
    const chunk = { data: bytes.slice(), utf8 }
    this.raw.push(chunk)
    if (this.stray) {
      if (this.stray.size < MAX_STRAY) this.stray.chunks.push(chunk.data)
      this.stray.size += chunk.data.length
    }
    this.rawBytes += chunk.data.length
    while (this.rawBytes > RAW_LIMIT && this.raw.length > 1) this.rawBytes -= this.raw.shift()!.data.length
    this.rawListener?.(chunk)
  }
  /** Returns what was received so far. Only one command line is shown at a time. */
  listenRaw(listener: RawListener) {
    this.rawListener = listener
    return [...this.raw]
  }
  unlistenRaw(listener: RawListener) {
    if (this.rawListener === listener) this.rawListener = undefined
  }
  private opened(port: Transport) {
    this.state.patch({ status: 'online', started: Date.now(), label: port.label, alert: null })
    if (port instanceof WebSerial && port.device) void this.ports.adopt(port.device)
  }
  /** Waits for the device and opens it with the same settings. Keeps the records, but every task
   * that sends has ended and stays off until the user starts it again. */
  private async recover(message: string) {
    const recovery = new AbortController()
    const { signal } = recovery
    this.recovery = recovery
    this.picked = undefined
    const lost = this.port
    const device = lost instanceof WebSerial ? lost.device : undefined
    const others = device ? this.ports.except(device) : []
    this.failures = Date.now() - this.state.read().started > STABLE ? 0 : this.failures + 1
    this.notify(`${message}，正在等待重连`, true)
    await this.release()
    this.mark('连接断开，等待重连')
    if (signal.aborted) return this.state.patch({ status: 'offline' })
    this.state.patch({ status: 'waiting' })
    try {
      let granted: SerialPort | undefined
      do {
        await delay(Math.min(MAX_RETRY, 1000 * 2 ** Math.min(this.failures, 4)), signal)
        if (device) {
          while (!(granted = this.picked ?? (await this.ports.returned(device, others))))
            await delay(1000, signal)
          signal.throwIfAborted()
        }
      } while (!(await this.reopen(this.create(granted, this.state.read().signals), signal)))
    } catch (err) {
      if (!signal.aborted) {
        this.notify(errorMessage(err), true)
        await this.disconnect()
      }
    }
  }
  /** Browsers forget an adapter without a serial number once it is unplugged. The user can name it
   * again while waiting, so the records stay. Must be called directly from a click. */
  async pickPort() {
    try {
      const port = await navigator.serial.requestPort()
      if (this.state.read().status === 'waiting') this.picked = port
    } catch (err) {
      this.notify(errorMessage(err), true)
    }
  }
  private async reopen(port: Transport, signal: AbortSignal) {
    this.port = port
    this.drop = false
    this.newLine()
    try {
      await port.connect()
      signal.throwIfAborted()
    } catch {
      this.failures++
      if (this.port === port) this.port = undefined
      await port.disconnect().catch(() => undefined)
      signal.throwIfAborted()
      return false
    }
    this.recovery = undefined
    this.mark('已重新连接')
    this.opened(port)
    this.notify('已重新连接，之前的发送任务不会自动继续')
    return true
  }
  async disconnect() {
    // The search owns its port and cleans up after itself.
    if (this.state.read().job === 'find') return this.stop()
    this.recovery?.abort()
    this.recovery = undefined
    if (!this.port) {
      if (this.state.read().status === 'waiting') this.state.patch({ status: 'offline' })
      return
    }
    const recording = this.recorder.state.read().active
    await this.release()
    if (recording) this.mark('已断开')
    this.state.patch({ status: 'offline' })
  }
  private async release() {
    const port = this.port!
    this.port = undefined
    this.state.patch({ status: 'closing' })
    this.stop()
    this.alert(null)
    try {
      await port.disconnect()
    } catch (err) {
      this.notify(errorMessage(err), true)
    }
    this.forget()
    this.engine.send({ type: 'boundary' })
    this.state.patch({ job: null, testing: 0, currentId: 0, checking: false, paused: false })
  }
  stop() {
    this.abort?.abort()
    this.decide(false)
  }
  decide(allowed: boolean) {
    this.resolveDecision?.(allowed)
    this.resolveDecision = undefined
    if (this.state.read().confirmation) this.state.patch({ confirmation: null })
  }
  private connection() {
    const { label, config } = this.state.read()
    const line = config.serial
    const framing = [line.dataBits, line.parity[0].toUpperCase(), line.stopBits].join('')
    return config.kind === 'serial' ? `${label} · ${line.baudRate} bps · ${framing}` : label
  }
  private confirm(
    title: string,
    detail: string,
    frames: string[],
    signal: AbortSignal,
    where?: string,
    look?: Pick<Confirmation, 'plain' | 'action'>,
  ) {
    signal.throwIfAborted()
    if (this.state.read().config.kind === 'mock') return Promise.resolve(true)
    const target = this.connection()
    return new Promise<boolean>((resolve) => {
      this.resolveDecision = resolve
      this.state.patch({ confirmation: { title, target: where ?? target, detail, frames, ...look } })
    })
  }
  private async run(job: Job, action: (signal: AbortSignal, port: Transport) => Promise<void>) {
    const s = this.state.read()
    if (!this.port || !connected(s)) return this.notify('请先连接设备', true)
    if (s.job) return this.notify('请先停止当前任务', true)
    const abort = new AbortController()
    this.abort = abort
    this.state.patch({ job, notice: null })
    try {
      await action(abort.signal, this.port)
    } catch (err) {
      if (!abort.signal.aborted) this.notify(errorMessage(err), true)
    } finally {
      if (this.abort === abort) {
        this.abort = undefined
        this.state.patch({ job: null, testing: 0, currentId: 0, checking: false })
      }
    }
  }
  private async write(packet: Packet, signal: AbortSignal, log = true) {
    signal.throwIfAborted()
    const port = this.port
    if (!port) throw Error('连接已关闭')
    const time = Date.now()
    await port.write(packet)
    if (this.port === port) {
      this.totals.tx += packet.data.length
      if (log) this.engine.bytes('TX', packet.data, time)
    }
  }
  private updateRate(baudRate: number) {
    const { config } = this.state.read()
    this.state.patch({ config: { ...config, serial: { ...config.serial, baudRate } } })
  }
  async changeRate(rate: number) {
    const s = this.state.read()
    if (s.config.kind === 'ws' || s.job || s.config.serial.baudRate === rate) return
    if (s.status === 'offline') return this.updateRate(rate)
    await this.run('rate', async (signal, port) => {
      if (!port.setBaud) return
      this.drop = true
      this.forget()
      this.engine.send({ type: 'boundary' })
      try {
        await port.setBaud(rate)
        signal.throwIfAborted()
        this.updateRate(rate)
        if (port instanceof MockDevice) this.alert(port.mismatch ? 'crcError' : null)
      } catch (error) {
        if (!signal.aborted) {
          try {
            await port.setBaud(s.config.serial.baudRate)
          } catch {
            await this.disconnect()
            this.notify('恢复原波特率失败，请重新连接', true)
          }
        }
        throw error
      } finally {
        this.drop = false
      }
    })
  }
  send(command: Command, interval?: number) {
    return this.run(interval !== undefined ? 'loop' : 'send', async (signal) => {
      if (interval !== undefined) uint('循环间隔', interval, 20, 3600000)
      const packet = await this.engine.call('encode', command)
      if (
        packet.containsWrite &&
        !(await this.confirm(
          '发送写入报文',
          interval ? `每 ${interval} ms 重复发送，直到手动停止` : '检测到可能的 Modbus 写寄存器报文',
          [hex(packet.data)],
          signal,
        ))
      )
        return
      do {
        const start = performance.now()
        await this.write(packet, signal)
        if (!interval) break
        await delay(Math.max(1, interval - (performance.now() - start)), signal)
      } while (!signal.aborted)
    })
  }

  /** Sends the steps in turn. Each one waits for the answer to the one before, and nothing more is
   * sent once an answer stays away. */
  sequence(steps: Step[]) {
    return this.run('steps', async (signal) => {
      const active = steps.filter((step) => step.on)
      if (!active.length) throw Error('请至少启用一条指令')
      const rules = active.map((step) => compileStep(step, this.state.read().encoding))
      const packets = await Promise.all(active.map((step) => this.engine.call('encode', step.command)))
      const label = (step: Step) => `「${brief(step.command.input)}」`
      const writing = active.filter((_, i) => packets[i].containsWrite)
      if (
        writing.length &&
        !(await this.confirm(
          '按顺序发送',
          `共 ${active.length} 条，依次发送。${writing.map(label).join('、')}可能是 Modbus 写寄存器报文。`,
          packets.map((p) => hex(p.data)),
          signal,
        ))
      )
        return
      const results: SequenceState['results'] = {}
      try {
        for (const [i, step] of active.entries()) {
          const at = i + 1
          this.state.patch({ sequence: { at, total: active.length, results: { ...results } } })
          const token = ++this.token
          const rule = rules[i]
          const { data } = packets[i]
          const answered = new Promise<void>((ok) => {
            this.matched = (from) => {
              if (from === token) ok()
            }
          })
          if (rule)
            this.engine.send({ type: 'listen', token, rules: [rule], command: copyToSkip(step, data, rule) })
          const start = performance.now()
          const note = (ok: boolean) => {
            results[step.id] = { ok, ms: Math.round(performance.now() - start) }
            this.state.patch({ sequence: { at, total: active.length, results: { ...results } } })
          }
          await this.write(packets[i], signal)
          if (!rule) {
            if (at < active.length) await delay(step.wait, signal)
            continue
          }
          const missing = `第 ${steps.indexOf(step) + 1} 条${label(step)}等了 ${step.wait} ms，没有收到「${brief(step.match)}」，已停止`
          try {
            await within(answered, step.wait, signal, missing)
          } catch (err) {
            if (!signal.aborted) {
              note(false)
              this.mark(missing)
            }
            throw err
          }
          note(true)
          if (at < active.length) await this.answerOver(signal)
        }
        this.notify(`已按顺序发完 ${active.length} 条指令`)
      } finally {
        this.matched = undefined
        this.engine.send({ type: 'unlisten' })
      }
    })
  }
  private async answerOver(signal: AbortSignal) {
    const end = performance.now() + ANSWER_REST
    for (;;) {
      const wait = Math.min(this.heard + ANSWER_GAP, end) - performance.now()
      if (wait <= 0) return
      await delay(wait, signal)
    }
  }

  /** Sends every key at once until stopped. It holds the bus like any other task, so nothing else
   * can send in between. Keys are not recorded, because they include passwords. */
  console() {
    return this.run('console', async (signal) => {
      const { label, config } = this.state.read()
      const device = `${config.kind} ${label}`
      if (
        this.consoleFor !== device &&
        !(await this.confirm(
          '开启命令行输入',
          '按下的每个键都会立即发给设备，不再逐条确认，也不检查是否为 Modbus 写入。设备询问终端信息时会自动回答。请勿用于正在控制机器的 RS-485 总线。粘贴多行内容前仍会先确认。断开后自动停止。',
          [],
          signal,
          undefined,
          { action: '开始输入' },
        ))
      )
        return
      this.consoleFor = device
      this.keys = Promise.resolve()
      this.engine.send({ type: 'hold', on: true })
      this.state.patch({ typing: true })
      try {
        await new Promise((_, fail) =>
          signal.addEventListener('abort', () => fail(signal.reason), { once: true }),
        )
      } finally {
        this.engine.send({ type: 'hold', on: false })
        this.state.patch({ typing: false })
      }
    })
  }
  /** Keys keep their order, also when the port is slow. */
  type(text: string) {
    const { typing, encoding } = this.state.read()
    const signal = this.abort?.signal
    if (!typing || !signal || !text) return
    let packet: Packet
    try {
      packet = { data: encodeText(text, encoding), format: encoding === 'utf-8' ? 'text' : 'hex' }
    } catch (err) {
      return this.notify(errorMessage(err), true)
    }
    this.keys = this.keys
      .then(() => (signal.aborted ? undefined : this.write(packet, signal, false)))
      .catch((err) => {
        if (signal.aborted) return
        this.notify(errorMessage(err), true)
        this.stop()
      })
  }
  /** Tells whether the pasted text may be sent. A shell runs each pasted line at once. */
  async allowPaste(text: string) {
    const { typing, encoding, confirmation } = this.state.read()
    const signal = this.abort?.signal
    if (!typing || !signal || confirmation) return false
    try {
      const data = encodeText(text, encoding)
      if (data.length > MAX_PASTE) throw Error('单次粘贴最多 64 KiB')
      const lines = text.split(/\r\n|\r|\n/)
      if (lines.length < 2 && !containsWrite(data)) return true
      const detail =
        lines.length > 1
          ? `共 ${lines.length} 行，设备会逐行执行。请核对内容。`
          : '内容里有可能是 Modbus 写寄存器的报文。'
      const allowed = await this.confirm('粘贴到命令行', detail, lines, signal, undefined, { plain: true })
      return allowed && !signal.aborted
    } catch (err) {
      if (!signal.aborted) this.notify(errorMessage(err), true)
      return false
    }
  }

  private canSwitchLines() {
    const { job } = this.state.read()
    if (job && job !== 'console') {
      this.notify('请先停止当前任务', true)
      return false
    }
    return !!this.port?.setSignals
  }
  /** Changes DTR or RTS. Many boards restart on this, so it only follows a click. */
  async setSignals(change: Partial<Signals>) {
    if (!this.canSwitchLines()) return
    const signals = { ...(this.state.read().signals ?? { dtr: true, rts: true }), ...change }
    try {
      await this.port!.setSignals!(signals)
      this.state.patch({ signals })
      const word = (on: boolean) => (on ? '开' : '关')
      this.mark(`DTR ${word(signals.dtr)}，RTS ${word(signals.rts)}`)
    } catch (err) {
      this.notify(errorMessage(err), true)
    }
  }
  /** The usual ESP circuit: RTS without DTR holds EN low, DTR without RTS pulls GPIO0 low, and
   * both together do nothing. Going back to equal levels starts the program, not the bootloader.
   * Boards with their own USB may only print while DTR is on, so its former level is kept. */
  async resetBoard() {
    const port = this.port
    if (!this.canSwitchLines() || !port?.setSignals || this.resetting) return
    this.resetting = true
    const before = this.state.read().signals ?? { dtr: true, rts: true }
    try {
      this.mark('复位 ESP')
      // The own USB port of an ESP32-S3 remembers DTR without RTS as "start the bootloader next time",
      // until both have been off.
      await port.setSignals({ dtr: false, rts: false })
      await new Promise((done) => setTimeout(done, BOTH_OFF))
      if (this.port !== port) return
      await port.setSignals({ dtr: false, rts: true })
      await new Promise((done) => setTimeout(done, RESET_PULSE))
      if (this.port !== port) return
      const level = before.dtr && before.rts
      const signals = { dtr: level, rts: level }
      await port.setSignals(signals)
      this.state.patch({ signals })
    } catch (err) {
      if (this.port === port) this.notify(`复位失败 · ${errorMessage(err)}`, true)
    } finally {
      this.resetting = false
    }
  }

  scanBaud(plan: BaudPlan) {
    return this.run('baud', async (signal, port) => {
      if (!port.setBaud) throw Error('通用 WebSocket 透传不支持配置设备波特率')
      const { rates, active, duration } = plan
      const original = this.state.read().config.serial.baudRate
      if (!rates.length) throw Error('请至少选择一个波特率')
      uint('采样时长', duration, 100, 10000)
      for (const rate of rates) uint('波特率', rate, 1, 12000000)
      const packet = active ? await this.engine.call('encode', active.command) : undefined
      if (active && packet) {
        patternBytes(active.match)
        if (
          !(await this.confirm(
            '主动波特率探测',
            `依次尝试 ${rates.join('、')} bps，每档发送一次，匹配即停止。${active.command.format === 'text' ? '回答看得懂但不匹配时，同一档再发一次。' : ''}`,
            [hex(packet.data)],
            signal,
          ))
        )
          return
      }
      this.alert(null)
      this.forget()
      this.state.patch({ baudResults: [], baudStep: 0, baudTotal: rates.length, baudActive: !!active })
      const results: BaudResult[] = []
      try {
        for (const rate of rates) {
          signal.throwIfAborted()
          this.state.patch({ testing: rate, baudStep: results.length + 1 })
          this.drop = true
          try {
            await port.setBaud(rate, true)
            await delay(200, signal)
            const measure = async () => {
              this.engine.send({ type: 'sample' })
              this.drop = false
              if (packet) await this.write(packet, signal)
              await delay(duration, signal)
              this.drop = true
              return this.engine.call('measure', active?.match)
            }
            let score = await measure()
            if (active?.command.format === 'text' && legible(score)) score = await measure()
            results.push({ ...score, baud: rate })
          } catch (err) {
            signal.throwIfAborted()
            results.push({
              baud: rate,
              size: 0,
              points: 0,
              lines: 0,
              matched: false,
              readable: 0,
              entropy: 0,
              error: errorMessage(err),
            })
          }
          this.state.patch({ baudResults: [...results].sort((a, b) => b.points - a.points) })
          if (active && results.at(-1)?.matched) break
        }
      } finally {
        this.drop = true
        this.engine.send({ type: 'stopSample' })
        try {
          if (this.port === port) await port.setBaud(original)
        } catch {
          await this.disconnect()
          this.notify('扫描结束后恢复原波特率失败，请重新连接', true)
        } finally {
          this.drop = false
        }
      }
    })
  }

  private async transact(
    req: Request,
    packet: Packet,
    timeout: number,
    signal: AbortSignal,
    inject = false,
    serial: Line = this.state.read().config.serial,
  ): Promise<Reply> {
    signal.throwIfAborted()
    await this.quiet(req, signal)
    const { port } = this
    const token = ++this.token
    const start = performance.now()
    const time = Date.now()
    let done!: (reply: Reply) => void
    let reject!: (reason: unknown) => void
    const result = new Promise<Reply>((ok, fail) => {
      done = ok
      reject = fail
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const stray = (this.stray = { chunks: [] as Uint8Array[], size: 0 })
    const strayBytes = () => {
      const all = hex(stray.chunks.reduce(joinBytes, new Uint8Array()).subarray(0, MAX_STRAY))
      return { hex: stray.size > MAX_STRAY ? all + ' …' : all, size: stray.size }
    }
    const record = (answer?: Answer): Reply => ({
      request: req,
      time,
      ms: Math.round(performance.now() - start),
      tx: hex(packet.data),
      rx: answer?.rx ?? '',
      result: answer?.result ?? { kind: 'timeout' },
      stray: answer || !stray.size ? undefined : strayBytes(),
    })
    let fallback: Reply | undefined
    this.waiting = (answer) => {
      const next = record(answer)
      const { kind } = answer.result
      this.mute.delete(req.id)
      if (answer.echoed) this.echo = true
      else if (answer.final) this.echo = false
      if (answer.final || (kind === 'crc' ? inject : this.echo === false)) return done(next)
      // Something better may follow until the time is up.
      fallback = kind === 'ok' ? { ...next, unsure: true } : next
    }
    this.engine.send({ type: 'expect', request: req, token, echo: !!this.echo })
    const cancel = () => reject(signal.reason)
    // Leave a silent interval before the next RTU request. Browser scheduling is approximate.
    const bits = 1 + serial.dataBits + serial.stopBits + (serial.parity === 'none' ? 0 : 1)
    const gap = Math.ceil(Math.max(1.75, (3500 * bits) / serial.baudRate))
    let sent = false
    let reply: Reply | undefined
    try {
      await this.write(packet, signal)
      sent = true
      signal.throwIfAborted()
      signal.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(() => done(fallback ?? record()), timeout)
      reply = await result
      this.deadline = performance.now() + gap
      if (reply.result.kind !== 'timeout') this.notSlow(req.id)
      return reply
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      this.waiting = undefined
      this.stray = undefined
      this.engine.send({ type: 'disarm' })
      const silent = !reply || reply.result.kind === 'timeout'
      // Any other reply differs from its request, so a copy of the request can only be an echo.
      if (silent && req.fn !== 6 && reply?.stray?.hex.includes(reply.tx)) this.echo = true
      const echo = req.fn === 6 && reply?.result.kind === 'ok' && !this.echo
      const patience = this.mute.has(req.id) ? LATE_MUTE : LATE
      const until = start + Math.max(patience, timeout + Math.min(timeout, LATE_MUTE))
      if (sent && port === this.port && (silent || echo))
        this.keep({ token, request: req, reply, silent, start, until, gap })
      else this.engine.send({ type: 'forget', token })
    }
  }
  private keep(request: Omit<Pending, 'over' | 'end'>) {
    let over!: () => void
    const pending: Pending = {
      ...request,
      over: new Promise((ok) => (over = ok)),
      end: () => {
        clearTimeout(timer)
        this.pending = this.pending.filter((p) => p !== pending)
        this.engine.send({ type: 'forget', token: request.token })
        over()
      },
    }
    const timer = setTimeout(() => {
      if (request.silent) {
        this.mute.add(request.request.id)
        this.notSlow(request.request.id)
      }
      pending.end()
    }, request.until - performance.now())
    this.pending.push(pending)
  }
  private notSlow(id: number) {
    if (this.state.read().slow?.id === id) this.state.patch({ slow: null })
  }
  /** The answer to a request that was already over. */
  private settle(answer: Answer) {
    const pending = this.pending.find((p) => p.token === answer.token)
    if (!pending || answer.result.kind === 'crc') return
    const { reply, silent, request, start, gap } = pending
    if (!silent && !answer.final) return
    const now = performance.now()
    const ms = Math.round(now - start)
    this.deadline = now + gap
    this.mute.delete(request.id)
    if (answer.echoed) this.echo = true
    pending.end()
    if (!reply) return
    if (!silent) {
      // What passed as the reply was only our own request.
      Object.assign(reply, { result: answer.result, rx: answer.rx, ms, unsure: undefined })
      return this.state.patch({})
    }
    reply.late = ms
    this.state.patch({ slow: { id: request.id, ms } })
  }
  /** RTU replies name neither the register nor the request, so a late one would pass as the answer to
   * the next request for that station. Many devices also do not listen before their reply is out. */
  private async quiet({ id }: Request, signal: AbortSignal) {
    for (const { silent, request, over, until, end } of [...this.pending]) {
      if (!silent) end()
      // It ends by itself. The delay is only there to let the user stop.
      else if (request.id === id) await Promise.race([over, delay(until - performance.now() + 100, signal)])
    }
    const wait = this.deadline - performance.now()
    if (wait > 0) await delay(wait, signal)
  }
  /** Nothing that was sent before can still be answered. */
  private forget() {
    for (const { end } of [...this.pending]) end()
    this.deadline = 0
  }
  private newLine() {
    this.forget()
    this.mute.clear()
    this.echo = this.state.read().config.kind === 'mock' ? false : undefined
  }
  private keepRead(record: Parameters<ReadLog['add']>[0]) {
    this.reads.add(record, this.state.read().config.kind === 'mock')
  }
  private noteRead(source: ReadSource, note: string) {
    this.keepRead({ time: Date.now(), source, connection: this.connection(), note })
  }
  /** A transaction that is kept for the export. */
  private async read(
    source: ReadSource,
    req: Request,
    packet: Packet,
    timeout: number,
    signal: AbortSignal,
    { inject, points }: { inject?: boolean; points?: Point[] } = {},
  ) {
    const connection = this.connection()
    try {
      const reply = await this.transact(req, packet, timeout, signal, inject)
      this.keepRead({ time: reply.time, source, connection, reply, points })
      return reply
    } catch (err) {
      if (!signal.aborted) this.noteRead(source, `读取中止 · ${errorMessage(err)}`)
      throw err
    }
  }
  /** The reading that runs now uses it from its next request on, without starting again. */
  changeTimeout(ms: number) {
    this.timeout = ms
  }
  /** `verify` reads the registers back after writing them. */
  query(
    req: Request,
    timeout: number,
    {
      interval,
      inject = false,
      verify = false,
    }: { interval?: number; inject?: boolean; verify?: boolean } = {},
  ) {
    return this.run(interval !== undefined ? 'poll' : 'once', async (signal, port) => {
      validateRequest(req)
      uint('响应超时', timeout, 20, 10000)
      const writing = req.fn === 6 || req.fn === 16
      if (interval !== undefined) {
        if (writing) throw Error('定时读取不支持写操作')
        uint('轮询间隔', interval, 100, 3600000)
      }
      const packet = await this.engine.call('frame', req)
      const back: Request | null = writing && verify ? { ...req, fn: 3, values: [] } : null
      const backPacket = back && (await this.engine.call('frame', back))
      if (
        writing &&
        !(await this.confirm(
          '写入寄存器',
          `从机 ${req.id} · 起始地址 ${req.address} · 写入 ${req.count} 个寄存器，值为 ${req.values.join('、')}` +
            (back ? '。写完再读一次这些地址来核对。' : ''),
          [packet, ...(backPacket ? [backPacket] : [])].map((p) => hex(p.data)),
          signal,
        ))
      )
        return
      this.timeout = timeout
      if (inject && port instanceof MockDevice) port.corrupt()
      let poll: PollState | null = interval ? { count: 0, failures: 0, time: 0 } : null
      this.state.patch({ poll })
      do {
        const start = performance.now()
        const last = writing
          ? await this.transact(req, packet, timeout, signal, inject)
          : await this.read(poll ? 'poll' : 'once', req, packet, this.timeout, signal, { inject })
        if (poll) {
          const failed = last.result.kind === 'ok' ? 0 : 1
          poll = { count: poll.count + 1, failures: poll.failures + failed, time: Date.now() }
        }
        this.state.patch({ last, poll })
        this.alertFor(last)
        if (back && backPacket) await this.readBack(last, back, backPacket, timeout, signal)
        if (!interval) break
        await delay(Math.max(1, interval - (performance.now() - start)), signal)
      } while (!signal.aborted)
    })
  }
  private async readBack(last: Reply, req: Request, packet: Packet, timeout: number, signal: AbortSignal) {
    // After a refusal or silence there is nothing to compare.
    const written = () => last.result.kind === 'ok' || last.result.kind === 'crc'
    if (!written()) return
    this.state.patch({ checking: true })
    await delay(STORE_TIME, signal)
    // What passed as the reply may have been an echo, followed by a refusal.
    if (!written()) return
    const check = await this.transact(req, packet, timeout, signal)
    this.state.patch({ last: { ...last, check } })
    this.alertFor(check)
  }
  /** Answers incoming messages until stopped. Never starts by itself, also not after reconnecting. */
  autoReply(rules: ReplyRule[]) {
    return this.run('reply', async (signal) => {
      const active = rules.filter((r) => r.on)
      if (!active.length) throw Error('请至少启用一条规则')
      const compiled = active.map((rule) => compileRule(rule, this.state.read().encoding))
      const packets = await Promise.all(active.map((r) => this.engine.call('encode', r.reply)))
      const label = (i: number) => `「${active[i].name || active[i].match}」`
      const looping = packets.flatMap(({ data }, i) =>
        compiled.some((rule) => matchesRule(rule, data)) ? [label(i)] : [],
      )
      const writing = packets.flatMap((p, i) => (p.containsWrite ? [label(i)] : []))
      const detail = [
        `收到匹配的内容后自动发送以下回复，直到手动停止或断开。共 ${active.length} 条规则。`,
        writing.length ? `${writing.join('、')}的回复可能是 Modbus 写寄存器报文。` : '',
        looping.length
          ? `${looping.join('、')}的回复本身也符合匹配条件，遇到会回传数据的设备或转换器可能反复触发。`
          : '',
      ].join('')
      if (
        !(await this.confirm(
          '开启自动应答',
          detail,
          packets.map((p) => hex(p.data)),
          signal,
        ))
      )
        return
      const token = ++this.token
      const queue: { index: number; due: number }[] = []
      let wake: (() => void) | undefined
      let looped = false
      this.state.patch({ replied: {} })
      this.matched = (from, index, echoing) => {
        if (from !== token) return
        looped ||= echoing
        queue.push({ index, due: performance.now() + active[index].delay })
        wake?.()
      }
      const cancel = () => wake?.()
      signal.addEventListener('abort', cancel)
      this.engine.send({ type: 'listen', token, rules: compiled })
      const recent: number[] = []
      try {
        while (!signal.aborted) {
          if (looped) throw Error('一直收到自己刚发出的内容，已停止自动应答')
          const next = queue.shift()
          if (!next) {
            await new Promise<void>((ok) => (wake = ok))
            continue
          }
          const now = performance.now()
          recent.push(now)
          while (now - recent[0] > REPLY_WINDOW) recent.shift()
          if (recent.length > MAX_REPLIES || queue.length > MAX_REPLIES)
            throw Error('回复过于频繁，可能在互相触发，已停止自动应答')
          if (next.due > now) await delay(next.due - now, signal)
          await this.write(packets[next.index], signal)
          const { replied } = this.state.read()
          const { id } = active[next.index]
          this.state.patch({ replied: { ...replied, [id]: (replied[id] ?? 0) + 1 } })
        }
      } finally {
        signal.removeEventListener('abort', cancel)
        this.matched = undefined
        this.engine.send({ type: 'unlisten' })
      }
    })
  }
  /** Reads all points in turn, then waits for the next round. Rounds never overlap. */
  monitor(plan: MonitorPlan) {
    return this.run('watch', async (signal) => {
      checkMonitor(plan)
      const requests = monitorRequests(plan)
      const packets = await Promise.all(requests.map((req) => this.engine.call('frame', req)))
      this.timeout = plan.timeout
      const curves = plotted(plan.points)
      this.engine.send({ type: 'plot', names: curves.map((c) => c.name) })
      let watch: WatchState = {
        rounds: 0,
        failures: 0,
        interval: plan.interval,
        plots: curves.length,
        samples: requests.map((request) => ({ request, values: null, time: 0, failure: null })),
      }
      this.state.patch({ watch })
      while (!signal.aborted) {
        const start = performance.now()
        let answered = false
        for (const [i, req] of requests.entries()) {
          const reply = await this.read('watch', req, packets[i], this.timeout, signal, {
            points: plan.points,
          })
          const { result } = reply
          const good = result.kind === 'ok'
          if (result.kind !== 'timeout') answered = true
          const time = Date.now()
          const values = plotValues(curves, reply)
          if (values.length) this.engine.send({ type: 'values', values, time })
          watch = {
            ...watch,
            failures: watch.failures + (good ? 0 : 1),
            samples: watch.samples.map((old, n) =>
              n !== i
                ? old
                : good
                  ? { request: req, values: result.values, time, failure: null }
                  : { ...old, failure: reply },
            ),
          }
          this.state.patch({ watch })
        }
        watch = { ...watch, rounds: watch.rounds + 1 }
        this.state.patch({ watch })
        this.alert(answered ? null : 'timeout')
        await delay(Math.max(1, plan.interval - (performance.now() - start)), signal)
      }
    })
  }
  scanIds(range: ScanRange) {
    return this.run('ids', async (signal) => {
      const plan = scanPlan(range)
      const packets = await Promise.all(plan.map((req) => this.engine.call('frame', req)))
      if (
        !(await this.confirm(
          '扫描从机地址',
          `从机 ${range.start}–${range.end} · 功能码 0${range.fn} · 每站只读地址 ${range.address} 的一个寄存器。`,
          packets.map((p) => hex(p.data)),
          signal,
        ))
      )
        return
      this.alert(null)
      this.state.patch({ scanTotal: plan.length, stations: [] })
      const stations: Reply[] = []
      for (const [i, req] of plan.entries()) {
        signal.throwIfAborted()
        this.state.patch({ currentId: req.id })
        const reply = await this.transact(req, packets[i], range.timeout, signal)
        stations.push(reply)
        this.state.patch({ stations: [...stations] })
      }
      if (stations.every((r) => r.result.kind === 'timeout')) this.alert('timeout')
    })
  }

  /** Tries every chosen port, rate, parity and station with a read-only request.
   * Runs outside a normal connection: `status` stays 'opening' and ends 'offline'. */
  async findDevice(plan: FindPlan) {
    const { config, job, status } = this.state.read()
    if (job || status === 'opening' || status === 'closing') return this.notify('请先停止当前任务', true)
    const known = this.ports.state.read().items
    const targets =
      config.kind === 'mock'
        ? [{ id: null, name: 'Mock · Modbus RTU' }]
        : known.filter((p) => plan.ports.includes(p.id))
    try {
      if (config.kind === 'ws') throw Error('WebSocket 透传不能切换串口参数')
      if (!targets.length) throw Error('请至少选择一个串口')
      checkFind(plan)
    } catch (err) {
      return this.notify(errorMessage(err), true)
    }
    const abort = new AbortController()
    const { signal } = abort
    const requests = scanPlan({ ...plan, address: 0, fn: 3 })
    const lines = findLines(plan, config.serial)
    const total = targets.length * lines.length * requests.length
    let state: FindState = { step: 0, total, current: '', hits: [], skipped: [], outcome: 'running' }
    const update = (next: Partial<FindState>) => this.state.patch({ find: (state = { ...state, ...next }) })
    let started = false
    try {
      await this.disconnect()
      if (this.state.read().status !== 'offline') return
      this.abort = abort
      this.state.patch({ ...blank, status: 'opening', job: 'find', notice: null })
      const packets = await Promise.all(requests.map((req) => this.engine.call('frame', req)))
      const allowed = await this.confirm(
        '自动找端口',
        `依次打开以上串口，尝试 ${lines.length} 组参数和站号 ${plan.start}–${plan.end}，最多发送 ${total} 次。只读地址 0 的一个寄存器，不写入。打开串口可能使部分开发板重启，请勿对正在控制机器的总线使用。`,
        packets.map((p) => hex(p.data)),
        signal,
        targets.map((t) => t.name).join('、'),
      )
      if (!allowed) return
      started = true
      this.engine.send({ type: 'boundary' })
      update({})
      for (const [index, target] of targets.entries()) {
        const before = index * lines.length * requests.length
        await this.probePort(target, lines, requests, packets, plan, signal, {
          step: (n, current) => update({ step: before + n, current }),
          hit: (hit) => update({ hits: [...state.hits, hit] }),
          skip: (reason) => update({ skipped: [...new Set([...state.skipped, reason])] }),
        })
        if (plan.first && state.hits.length) break
      }
      update({ outcome: 'done', current: '' })
    } catch (err) {
      if (started) update({ outcome: 'stopped', current: '' })
      if (!signal.aborted) this.notify(errorMessage(err), true)
    } finally {
      if (this.abort === abort) {
        this.abort = undefined
        this.state.patch({ status: 'offline', job: null })
      }
    }
  }
  private async probePort(
    target: { id: number | null; name: string },
    lines: Line[],
    requests: Request[],
    packets: Packet[],
    plan: FindPlan,
    signal: AbortSignal,
    report: {
      step: (n: number, current: string) => void
      hit: (hit: Hit) => void
      skip: (reason: string) => void
    },
  ) {
    const { config } = this.state.read()
    const granted = this.ports.get(target.id)
    if (config.kind === 'serial' && !granted) return report.skip(`${target.name}：已拔出`)
    // Losing this port ends its own probe only. The search goes on with the next one.
    const local = new AbortController()
    const forward = () => local.abort(signal.reason)
    signal.addEventListener('abort', forward, { once: true })
    const sink: Sink = {
      receive: (bytes) => {
        if (this.drop || this.port !== port) return
        this.totals.rx += bytes.byteLength
        this.engine.bytes('RX', bytes, Date.now())
      },
      lost: (message) => local.abort(Error(message)),
    }
    const port: Transport = granted
      ? new WebSerial(lines[0], sink, granted)
      : new MockDevice(
          config.mock,
          lines[0].baudRate,
          sink,
          (data, corrupt) => this.engine.call('simulate', { data, corrupt }),
          lines[0].parity,
        )
    this.port = port
    this.newLine()
    const { settle, timeout, rest } = pace(plan)
    try {
      signal.throwIfAborted()
      for (const [i, line] of lines.entries()) {
        const before = i * requests.length
        let found = false
        const silent = new Set<Reply>()
        const hit = (id: number, ms: number) => {
          found = true
          report.hit({ port: target.id, name: target.name, line, id, ms })
        }
        // An answer that comes while another station is being asked still counts.
        const collect = () => {
          for (const reply of silent) {
            if (!reply.late) continue
            silent.delete(reply)
            hit(reply.request.id, reply.late)
          }
        }
        report.step(before, `${target.name} · ${lineText(line)}`)
        this.drop = true
        this.forget()
        try {
          await within(i ? port.setLine!(line) : port.connect(), 6000, local.signal, OPEN_STUCK)
          await delay(settle, local.signal)
        } catch (err) {
          local.signal.throwIfAborted()
          // Later settings would only queue behind the open that never returned.
          if (err instanceof Error && err.message === OPEN_STUCK) throw err
          report.skip(`${target.name}：${errorMessage(err)}`)
          continue
        }
        this.drop = false
        for (const [n, req] of requests.entries()) {
          report.step(before + n, `${target.name} · ${lineText(line)} · 站号 ${req.id}`)
          const wait = replyTimeout(timeout, line.baudRate)
          const reply = await this.transact(req, packets[n], wait, local.signal, false, line)
          const { kind } = reply.result
          // An exception reply also proves the station and the line setting. Noise has no valid CRC.
          if (kind === 'ok' || kind === 'exception') hit(req.id, reply.ms)
          else if (kind === 'timeout') silent.add(reply)
          collect()
        }
        // The stations asked last have had the least time to answer.
        if (silent.size) await delay(rest, local.signal)
        collect()
        report.step(before + requests.length, '')
        if (found && plan.first) return
      }
    } catch (err) {
      signal.throwIfAborted()
      report.skip(`${target.name}：${errorMessage(err)}`)
    } finally {
      signal.removeEventListener('abort', forward)
      if (this.port === port) this.port = undefined
      this.drop = false
      this.forget()
      // A driver stuck in open() must not keep the page busy. The close stays queued behind it.
      const closing = port.disconnect().catch(() => undefined)
      await Promise.race([closing, new Promise((done) => setTimeout(done, 1500))])
      this.engine.send({ type: 'boundary' })
    }
  }
  /** Connects with a found setting. The Modbus page picks up the station number. */
  async useHit(hit: Hit) {
    const { config, job, status } = this.state.read()
    if (job || status === 'opening' || status === 'closing') return
    if (hit.port !== null && !this.ports.get(hit.port)) return this.notify('这个串口已拔出', true)
    await this.disconnect()
    if (hit.port !== null) this.ports.select(hit.port)
    this.state.patch({ config: { ...config, serial: hit.line }, foundId: hit.id })
    await this.connect()
  }
}
