import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSerial, serialAvailable } from '../src/transports/webSerial'
import { socketURL } from '../src/transports/websocket'
import { defaults, type Sink } from '../src/transports/types'

afterEach(() => vi.unstubAllGlobals())
function fakeSerial() {
  const calls: string[] = []
  let reader!: ReadableStreamDefaultController<Uint8Array>
  const createStream = () =>
    new ReadableStream<Uint8Array>({
      start(c) {
        reader = c
      },
      cancel() {
        calls.push('cancel')
      },
    })
  const port = Object.assign(new EventTarget(), {
    getInfo: () => ({ usbVendorId: 0x14, usbProductId: 0x203 }),
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
    open: async (opts: SerialOptions) => {
      calls.push('open ' + opts.baudRate)
      if (opts.baudRate === 999999) throw Error('Unsupported rate')
      port.readable = createStream()
      port.writable = new WritableStream<Uint8Array>({
        write(v) {
          calls.push('sent ' + v.length)
        },
      })
    },
    close: async () => {
      expect(port.readable?.locked).toBe(false)
      expect(port.writable?.locked).toBe(false)
      calls.push('close')
      port.readable = port.writable = null
    },
  })
  const requestPort = vi.fn(async () => port)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('navigator', { serial: { requestPort } })
  const sink: Sink = { receive: vi.fn(), lost: vi.fn() }
  const adapter = new WebSerial(defaults.serial, sink)
  return {
    port,
    adapter,
    requestPort,
    calls,
    sink,
    frameError() {
      reader.error(new DOMException('Parity', 'ParityError'))
      port.readable = createStream()
    },
    receive() {
      reader.enqueue(new Uint8Array([1, 2, 3]))
    },
  }
}

describe('Web Serial edge cases', () => {
  it('detects missing capability before prompting', async () => {
    const { requestPort, adapter } = fakeSerial()
    vi.stubGlobal('isSecureContext', false)
    expect(serialAvailable()).toBe(false)
    await expect(adapter.connect()).rejects.toThrow('Web Serial')
    expect(requestPort).not.toHaveBeenCalled()
  })
  it('can reopen the original port after a driver rejects a baud rate', async () => {
    const { adapter, requestPort, calls } = fakeSerial()
    await adapter.connect()
    await expect(adapter.setBaud(999999)).rejects.toThrow('Unsupported rate')
    await adapter.setBaud(115200)
    await adapter.write({ data: Uint8Array.of(99), format: 'hex' })
    await adapter.disconnect()
    await adapter.disconnect()
    expect(calls).toEqual([
      'open 115200',
      'cancel',
      'close',
      'open 999999',
      'open 115200',
      'sent 1',
      'cancel',
      'close',
    ])
    expect(requestPort).toHaveBeenCalledTimes(1)
    await expect(adapter.write({ data: new Uint8Array(1), format: 'hex' })).rejects.toThrow('未连接')
  })
  it('continues reading from a replacement stream after a parity error', async () => {
    const { adapter, frameError, receive, sink, port } = fakeSerial()
    await adapter.connect()
    frameError()
    receive()
    await vi.waitFor(() => expect(sink.receive).toHaveBeenCalledWith(Uint8Array.of(1, 2, 3)))
    expect(sink.lost).not.toHaveBeenCalled()
    port.dispatchEvent(new Event('disconnect'))
    expect(sink.lost).toHaveBeenCalledOnce()
    await adapter.disconnect()
    port.dispatchEvent(new Event('disconnect'))
    expect(sink.lost).toHaveBeenCalledOnce()
  })
  it('cancels right after a packet while data keeps coming', async () => {
    const { adapter, receive, sink, calls } = fakeSerial()
    await adapter.connect()
    receive()
    await vi.waitFor(() => expect(sink.receive).toHaveBeenCalledOnce())
    const closed = adapter.disconnect()
    await new Promise((done) => setTimeout(done, 20))
    expect(calls).toEqual(['open 115200'])
    receive()
    await closed
    expect(calls).toEqual(['open 115200', 'cancel', 'close'])
    expect(sink.receive).toHaveBeenCalledOnce()
    expect(sink.lost).not.toHaveBeenCalled()
  })
  it('lets the buffer fill up when packets come too fast to stop between them', async () => {
    const { adapter, receive, sink, calls, port } = fakeSerial()
    const open = vi.spyOn(port, 'open')
    await adapter.connect()
    await adapter.setBaud(921600, true)
    expect(open.mock.calls.map(([o]) => o.bufferSize)).toEqual([32768, 4096])
    const { port1, port2 } = new MessageChannel()
    let sent = 0
    port1.onmessage = () => {
      if (!port.readable) return port1.close()
      for (let i = 0; i < 5; i++) receive()
      sent += 5
      port2.postMessage(0)
    }
    port2.postMessage(0)
    await vi.waitFor(() => expect(sink.receive).toHaveBeenCalled())
    const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel')
    const read = vi.spyOn(ReadableStreamDefaultReader.prototype, 'read')
    const closed = adapter.disconnect()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
    // Reading had stopped long before, while the device went on sending.
    expect(sent - read.mock.calls.length).toBeGreaterThan(100)
    vi.restoreAllMocks()
    await closed
    expect(calls.slice(-2)).toEqual(['cancel', 'close'])
    expect(sink.lost).not.toHaveBeenCalled()
  })
  it('closes without another packet when the device falls silent', async () => {
    const { adapter, receive, sink, calls } = fakeSerial()
    await adapter.connect()
    receive()
    await vi.waitFor(() => expect(sink.receive).toHaveBeenCalledOnce())
    await adapter.setBaud(9600)
    const start = performance.now()
    await adapter.disconnect()
    expect(performance.now() - start).toBeLessThan(50)
    expect(calls).toEqual(['open 115200', 'cancel', 'close', 'open 9600', 'cancel', 'close'])
  })
  it('serializes rapid switch and close requests', async () => {
    const { adapter, calls } = fakeSerial()
    await adapter.connect()
    await Promise.all([adapter.setBaud(9600), adapter.setBaud(19200), adapter.disconnect()])
    expect(calls).toEqual([
      'open 115200',
      'cancel',
      'close',
      'open 9600',
      'cancel',
      'close',
      'open 19200',
      'cancel',
      'close',
    ])
  })
})
describe('WebSocket configuration', () => {
  it.each([
    'bad input',
    'https://example.com',
    'wss://device.local/uart#not-a-channel',
    'ws://a:b@device.local/',
  ])('rejects %s before opening a socket', (v) => {
    expect(() => socketURL(v)).toThrow()
  })
  it('keeps paths and query parameters intact when connecting', () => {
    expect(socketURL('wss://devices.example.com/lab/uart?station=7').pathname).toBe('/lab/uart')
    expect(socketURL('ws://[::1]:8080/?station=1').searchParams.get('station')).toBe('1')
  })
})
