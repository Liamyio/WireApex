import { commandBytes, hex } from '../protocols/raw'
import { checksumOf, withChecksum } from '../protocols/checksum'
import { containsWrite, requestFrame, ReplyFramer } from '../protocols/modbusRtu'
import { VirtualBus } from '../protocols/virtualSlave'
import { Responder } from '../protocols/autoReply'
import { scoreBaud } from '../services/scanner/baud'
import { WaveStore } from './waves'
import type { Encoding } from '../protocols/encoding'
import { TerminalStream } from './stream'
import type { Input, Output, Calls, CallKey } from './messages'

const emit = (msg: Output, transfer: Transferable[] = []) => self.postMessage(msg, { transfer })
let generation = 0
let encoding: Encoding = 'utf-8'
let waves = new WaveStore()
let bus = new VirtualBus()
/** Requests whose reply may still arrive, by token. */
const framers = new Map<number, ReplyFramer>()
/** The request in flight. Until its reply is complete, received bytes are no text. */
let armed = 0
let responder: Responder | undefined
let collecting = false
let sampleSize = 0
const sample = new Uint8Array(131072)
const stream = new TerminalStream((text, t) => {
  if (!collecting) waves.append(text, t)
})

type Handlers = { [K in CallKey]: (arg: Calls[K][0]) => Calls[K][1] }
const handlers: Handlers = {
  encode(cmd) {
    const kind = checksumOf(cmd)
    const data = withChecksum(commandBytes(cmd, encoding), kind)
    // A WebSocket text message can only carry UTF-8.
    const format = kind !== 'none' || encoding !== 'utf-8' ? 'hex' : cmd.format
    return { data, format, containsWrite: containsWrite(data) }
  },
  frame: (req) => ({ data: requestFrame(req), format: 'hex' }),
  simulate({ data, corrupt }) {
    const response = bus.respond(data, Date.now())
    if (response && corrupt) response[response.length - 1] ^= 0x10
    return response
  },
  measure(pattern) {
    collecting = false
    stream.boundary()
    return scoreBaud(sample.subarray(0, sampleSize), pattern)
  },
  wave: ({ span, width, ended }) => waves.snapshot(Date.now(), span, width, ended),
}

function rpc<K extends CallKey>(id: number, key: K, body: Calls[K][0]) {
  try {
    const value = handlers[key](body)
    const transfers: Transferable[] = []
    if (value instanceof Uint8Array) transfers.push(value.buffer)
    else if (value && 'data' in value) transfers.push(value.data.buffer)
    else if (value && 'traces' in value) for (const trace of value.traces) transfers.push(trace.points.buffer)
    emit({ type: 'return', id, value }, transfers)
  } catch (err) {
    emit({ type: 'return', id, error: err instanceof Error ? err.message : String(err) })
  }
}

// Rows that the screen no longer needs still belong in a recording.
function emitRows(now: number) {
  const rows = stream.take(now, true)
  if (rows.length) emit({ type: 'logs', rows, generation })
}
function finishRows() {
  stream.endLine()
  emitRows(Date.now())
}

self.onmessage = ({ data: msg }: MessageEvent<Input>) => {
  switch (msg.type) {
    case 'call':
      rpc(msg.id, msg.key, msg.body)
      break
    case 'reset':
      finishRows()
      generation++
      waves = new WaveStore()
      bus = new VirtualBus()
      stream.clear()
      framers.clear()
      armed = 0
      collecting = false
      break
    case 'boundary':
      stream.boundary()
      break
    case 'resetWave':
      stream.boundary()
      waves = new WaveStore()
      break
    case 'clear':
      finishRows()
      generation++
      stream.clear()
      break
    case 'sample':
      stream.boundary()
      collecting = true
      sampleSize = 0
      break
    case 'stopSample':
      stream.boundary()
      collecting = false
      break
    case 'expect':
      stream.boundary()
      framers.set(msg.token, new ReplyFramer(msg.request, msg.echo))
      armed = msg.token
      break
    case 'plot':
      waves.keep(msg.names)
      break
    case 'values':
      waves.add(msg.values, msg.time)
      break
    case 'encoding':
      encoding = msg.encoding
      stream.setEncoding(encoding)
      break
    case 'hold':
      stream.hold = msg.on
      break
    case 'mark':
      stream.mark(msg.text, msg.time)
      break
    case 'listen': {
      responder?.stop()
      const { token, rules, command } = msg
      const matched = (index: number, echoing: boolean) => emit({ type: 'matched', token, index, echoing })
      responder = new Responder(rules, matched, command)
      break
    }
    case 'unlisten':
      responder?.stop()
      responder = undefined
      break
    case 'disarm':
      armed = 0
      break
    case 'forget':
      framers.delete(msg.token)
      break
    case 'bytes': {
      const { data, dir, time } = msg
      if (msg.textMessage && !armed) stream.endLine()
      stream.feed(dir, data, time, !!armed, msg.textMessage)
      if (msg.textMessage && !armed) stream.endMessage(time)
      if (stream.waiting > 1000) emitRows(time)
      if (dir === 'TX') responder?.sent(data)
      if (dir === 'RX') {
        if (collecting && sampleSize < sample.length) {
          const next = data.subarray(0, sample.length - sampleSize)
          sample.set(next, sampleSize)
          sampleSize += next.length
        }
        responder?.feed(data)
        if (msg.textMessage) responder?.end(true)
        for (const [token, framer] of framers) {
          const match = framer.push(data)
          if (!match) continue
          const { frame, ...answer } = match
          emit({ type: 'answer', token, rx: hex(frame), ...answer })
          if (!answer.final) continue
          framers.delete(token)
          if (armed === token) armed = 0
        }
      }
      break
    }
  }
}

setInterval(() => emitRows(Date.now()), 33)
