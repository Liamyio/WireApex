import { afterEach, describe, expect, it, vi } from 'vitest'
import { Ansi, applySgr } from '../src/protocols/ansi'
import { encodeText } from '../src/protocols/encoding'
import { commandBytes, fromHex, hex, textEncoder } from '../src/protocols/raw'
import { compileRule, matchesRule } from '../src/protocols/autoReply'
import { filterRows, noQuery, pieces, searchPattern } from '../src/services/logSearch'
import { PortList } from '../src/services/ports'
import { Recorder } from '../src/services/recorder'
import { MockShell } from '../src/transports/mockShell'
import { defaults } from '../src/transports/types'
import { WebSerial } from '../src/transports/webSerial'
import type { LogEntry } from '../src/workers/messages'
import { decodeAgain } from '../src/workers/rowText'
import { TerminalStream } from '../src/workers/stream'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const bytes = (s: string) => textEncoder.encode(s)

describe('GBK', () => {
  it('encodes what the browser can only decode, and names what does not fit', () => {
    expect(hex(encodeText('温度 25℃\r\n', 'gbk'))).toBe('CE C2 B6 C8 20 32 35 A1 E6 0D 0A')
    const all = '中文，。！？「」你好￥'
    expect(new TextDecoder('gbk').decode(encodeText(all, 'gbk'))).toBe(all)
    expect(() => encodeText('😀', 'gbk')).toThrow('😀')
    const command = { input: '中', format: 'text', eol: 'none', crc: false } as const
    expect(hex(commandBytes(command, 'gbk'))).toBe('D6 D0')
    expect(hex(commandBytes(command))).toBe('E4 B8 AD')
  })
  it('keeps a character that arrives in two parts, in rows and in wave names', () => {
    const names: string[] = []
    const stream = new TerminalStream((line) => names.push(line))
    stream.setEncoding('gbk')
    const data = encodeText('温度:25.4\r\n', 'gbk')
    stream.feed('RX', data.subarray(0, 3), 0, false)
    const first = stream.take(100)
    stream.feed('RX', data.subarray(3), 110, false)
    const rows = [...first, ...stream.take(120)]
    expect(rows.map((r) => r.text)).toEqual(['温', '度:25.4'])
    expect(names).toEqual(['温度:25.4\r\n'])
    expect(decodeAgain(decodeAgain(rows, 'utf-8'), 'gbk').map((r) => r.text)).toEqual(['温', '度:25.4'])
  })
  it('leaves WebSocket text messages in UTF-8', () => {
    const stream = new TerminalStream(() => {})
    stream.setEncoding('gbk')
    stream.feed('RX', bytes('温度'), 0, false, true)
    stream.endMessage(0)
    const rows = stream.take(1)
    expect(rows[0].text).toBe('温度')
    expect(decodeAgain(rows, 'gbk')[0].text).toBe('温度')
  })
  it('is used by automatic replies', () => {
    const reply = { input: '好', format: 'text', eol: 'none', crc: false } as const
    const rule = { id: '', on: true, name: '', mode: 'equal', matchCrc: false, delay: 0, reply } as const
    const compiled = compileRule({ ...rule, format: 'text', match: '温度' }, 'gbk')
    expect(matchesRule(compiled, encodeText('温度\r\n', 'gbk'))).toBe(true)
    expect(matchesRule(compiled, bytes('温度\r\n'))).toBe(false)
  })
})

describe('colours', () => {
  it('reads basic, 256 and true colours and resets', () => {
    expect(applySgr({}, '1;31;44')).toEqual({ bold: true, fg: 'a1', bg: 'a4' })
    expect(applySgr({ bold: true, fg: 'a1' }, '39;22;93')).toEqual({ fg: 'a11' })
    expect(applySgr({}, '38;5;196;48;2;1;2;3')).toEqual({ fg: '#ff0000', bg: '#010203' })
    expect(applySgr({ fg: 'a1' }, '')).toEqual({})
  })
  it('joins a sequence split across chunks and drops cursor and title commands', () => {
    const ansi = new Ansi()
    expect(ansi.feed('a\x1b[0;3')).toEqual({ text: 'a' })
    expect(ansi.feed('2mok\x1b[0m\x1b[2K\x1b]0;title\x07!')).toEqual({
      text: 'ok!',
      spans: [{ at: 0, end: 2, style: { fg: 'a2' } }],
    })
  })
  it('does not swallow noise after a stray ESC', () => {
    const ansi = new Ansi()
    expect(ansi.feed('\x1b\x01abc').text).toBe('\x1b\x01abc')
    const long = ansi.feed('\x1b]' + 'x'.repeat(400)).text + ansi.feed('end').text
    expect(long.length).toBeGreaterThan(400)
    expect(long.endsWith('end')).toBe(true)
  })
  it('shows ESP logs without control codes and keeps every byte in HEX', () => {
    const stream = new TerminalStream(() => {})
    stream.feed('RX', bytes('\x1b[0;31mE (10) app: 故障\x1b[0m\r\nnext\n'), 0, false)
    const [row, next] = stream.take(1)
    expect(row.text).toBe('E (10) app: 故障')
    expect(row.spans).toEqual([{ at: 0, end: row.text.length, style: { fg: 'a1' } }])
    expect(row.hex.startsWith('1B 5B 30')).toBe(true)
    expect(next.spans).toBeUndefined()
  })
})

describe('rows', () => {
  it('waits for whole lines while keys are typed, and hands a recording all rows', () => {
    const stream = new TerminalStream(() => {})
    stream.hold = true
    stream.feed('RX', bytes('l'), 0, false)
    expect(stream.take(500)).toEqual([])
    stream.feed('RX', bytes('s\r\n'), 600, false)
    expect(stream.take(601).map((r) => r.text)).toEqual(['ls'])
    stream.feed('RX', bytes('A\n'.repeat(5000)), 700, false)
    expect(stream.take(701, true)).toHaveLength(5000)
  })
  it('puts a mark after the unfinished line before it', () => {
    const stream = new TerminalStream(() => {})
    stream.feed('RX', bytes('half'), 0, false)
    stream.mark('连接断开', 5)
    expect(stream.take(6).map((r) => [r.dir, r.text])).toEqual([
      ['RX', 'half'],
      ['mark', '连接断开'],
    ])
  })
})

const row = (id: number, dir: LogEntry['dir'], text: string): LogEntry => ({
  id,
  dir,
  text,
  time: id,
  hex: hex(bytes(text)),
  size: text.length,
})
describe('search', () => {
  const rows = [row(1, 'RX', 'Error [1]'), row(2, 'TX', 'AT'), row(3, 'RX', 'ok'), row(4, 'mark', '断开')]
  const ids = (text: string, dir: 'all' | 'RX' | 'TX' = 'all', format: 'text' | 'hex' = 'text') =>
    filterRows(rows, { ...noQuery, text, dir }, format).map((r) => r.id)
  it('ignores case, treats symbols literally and accepts HEX without spaces', () => {
    expect(ids('ERROR [')).toEqual([1])
    expect(ids('', 'TX')).toEqual([2])
    expect(ids('o', 'RX')).toEqual([1, 3])
    expect(ids('4154', 'all', 'hex')).toEqual([2])
    expect(ids('0x41, 0x54', 'all', 'hex')).toEqual([2])
    expect(ids('')).toHaveLength(4)
  })
  it('cuts a row at colours and matches', () => {
    const style = { fg: 'a1' }
    expect(pieces('abcd', [{ at: 0, end: 3, style }], searchPattern('CD', 'text'))).toEqual([
      { text: 'ab', style, hit: false },
      { text: 'c', style, hit: true },
      { text: 'd', style: undefined, hit: true },
    ])
  })
})

/** A folder in memory. Like the browser, it only changes a file when the writer closes. */
function fakeFolder(broken = false) {
  const files = new Map<string, Uint8Array>()
  const dir = {
    name: 'logs',
    getFileHandle: async (name: string) => ({
      createWritable: async ({ keepExistingData }: { keepExistingData: boolean }) => {
        let data = keepExistingData ? (files.get(name) ?? new Uint8Array()) : new Uint8Array()
        let at = 0
        return {
          seek: async (n: number) => void (at = n),
          write: async (blob: Blob) => {
            if (broken) throw Error('磁盘已满')
            const added = new Uint8Array(await blob.arrayBuffer())
            const next = new Uint8Array(at + added.length)
            next.set(data.subarray(0, at))
            next.set(added, at)
            data = next
          },
          close: async () => void files.set(name, data),
        }
      },
    }),
  }
  vi.stubGlobal('showDirectoryPicker', async () => dir)
  return { files, text: () => [...files.values()].map((d) => new TextDecoder().decode(d)).join('') }
}
describe('recording', () => {
  it('writes nothing before start, everything after it, and the rest on stop', async () => {
    const { files, text } = fakeFolder()
    const recorder = new Recorder(() => {})
    recorder.push([row(1, 'RX', 'before')])
    await recorder.start('both')
    recorder.push([row(2, 'RX', '你好'), row(3, 'mark', '连接断开')])
    const saving = recorder.save()
    recorder.push([row(4, 'TX', 'late')])
    await saving
    await recorder.stop()
    recorder.push([row(5, 'RX', 'after')])
    expect(files.size).toBe(1)
    expect(text()).toMatch(/开始记录[^]*RX  你好  \|  E4 BD A0[^]*--  连接断开[^]*TX  late[^]*停止记录/)
    expect(text()).not.toMatch(/before|after/)
  })
  it('starts a new file at the size limit without losing rows', async () => {
    const { files, text } = fakeFolder()
    const recorder = new Recorder(() => {})
    await recorder.start('text')
    const block = 'x'.repeat(3_000_000)
    for (let i = 0; i < 8; i++) {
      recorder.push([row(i, 'RX', `${i}:${block}`)])
      await recorder.save()
    }
    await recorder.stop()
    expect(files.size).toBe(2)
    expect(text().match(/\d:x/g)).toEqual(['0:x', '1:x', '2:x', '3:x', '4:x', '5:x', '6:x', '7:x'])
  })
  it('stops and tells when the disk refuses', async () => {
    fakeFolder(true)
    const errors: string[] = []
    const recorder = new Recorder((message) => errors.push(message))
    await recorder.start('text')
    expect(recorder.state.read().active).toBe(false)
    expect(errors).toEqual(['存文件失败，已停止 · 磁盘已满'])
  })
})

describe('serial port after a loss', () => {
  const device = (usbProductId: number, serial = {}) =>
    Object.assign(new EventTarget(), { getInfo: () => ({ usbVendorId: 1, usbProductId }), ...serial })
  const list = (ports: object[]) => {
    vi.stubGlobal('navigator', { serial: { getPorts: async () => ports } })
    return new PortList(() => false)
  }
  it('takes the same object or a single new one of the same model', async () => {
    const old = device(1) as unknown as SerialPort
    const fresh = device(1) as unknown as SerialPort
    const other = device(2) as unknown as SerialPort
    expect(await list([other, old]).returned(old, [other])).toBe(old)
    expect(await list([other, fresh]).returned(old, [other])).toBe(fresh)
    expect(await list([other]).returned(old, [other])).toBeUndefined()
    const absent = device(1, { connected: false }) as unknown as SerialPort
    expect(await list([absent]).returned(absent, [])).toBeUndefined()
  })
  it('does not guess between adapters of the same model', async () => {
    const old = device(1) as unknown as SerialPort
    const twin = device(1) as unknown as SerialPort
    const fresh = device(1) as unknown as SerialPort
    expect(await list([twin, fresh]).returned(old, [twin])).toBeUndefined()
    expect(await list([twin, fresh]).returned(old, [])).toBeUndefined()
  })
  it('sets the control lines again after reopening, and leaves RTS to flow control', async () => {
    vi.stubGlobal('isSecureContext', true)
    const calls: unknown[] = []
    const port = Object.assign(new EventTarget(), {
      getInfo: () => ({}),
      readable: null as unknown,
      writable: null as unknown,
      open: async () => {
        calls.push('open')
        port.readable = new ReadableStream()
        port.writable = new WritableStream()
      },
      close: async () => void calls.push('close'),
      setSignals: async (s: SerialOutputSignals) => void calls.push(s),
    })
    vi.stubGlobal('navigator', { serial: { requestPort: async () => port } })
    const sink = { receive: vi.fn(), lost: vi.fn() }
    const plain = new WebSerial(defaults.serial, sink)
    await plain.connect()
    await plain.setSignals({ dtr: false, rts: true })
    await plain.setBaud(9600)
    await plain.disconnect()
    const lines = { dataTerminalReady: false, requestToSend: true }
    expect(calls).toEqual(['open', lines, 'close', 'open', lines, 'close'])
    calls.length = 0
    const flow = new WebSerial({ ...defaults.serial, flowControl: 'hardware' }, sink, undefined, {
      dtr: true,
      rts: false,
    })
    await flow.connect()
    await flow.disconnect()
    expect(calls).toEqual(['open', { dataTerminalReady: true }, 'close'])
    await expect(flow.setSignals({ dtr: true, rts: true })).rejects.toThrow('未连接')
  })
})

describe('mock shell', () => {
  it('completes, edits in the middle, recalls and interrupts', () => {
    vi.useFakeTimers()
    let out = ''
    const shell = new MockShell((data) => (out += new TextDecoder().decode(data)))
    shell.boot()
    shell.feed(bytes('ec\thx\x1b[D'))
    shell.feed(bytes('i\x1b'))
    shell.feed(bytes('[C\x7f!\r'))
    expect(out).toContain('hi!\r\n')
    out = ''
    shell.feed(bytes('\x1b[A\r'))
    expect(out).toContain('hi!\r\n')
    shell.feed(bytes('top\r'))
    vi.advanceTimersByTime(1000)
    shell.feed(bytes('\x03'))
    out = ''
    vi.advanceTimersByTime(1000)
    expect(out).toBe('')
    shell.feed(bytes('nope\r'))
    expect(out).toContain('nope: command not found')
    shell.feed(fromHex('03'))
    expect(out).toContain('^C')
  })
})
