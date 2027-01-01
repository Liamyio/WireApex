import { afterEach, describe, expect, it, vi } from 'vitest'
import { baudOptions, extraBauds } from '../src/services/scanner/baud'
import { checkFind, findDuration, findLines, replyTimeout, type FindPlan } from '../src/services/scanner/find'
import { PortList } from '../src/services/ports'
import { delay, within } from '../src/services/store'
import { defaults } from '../src/transports/types'
import { macRate, portName, WebSerial } from '../src/transports/webSerial'

afterEach(() => vi.unstubAllGlobals())
const plan: FindPlan = {
  ports: [1],
  rates: [115200, 9600],
  parities: ['even', 'none'],
  start: 1,
  end: 10,
  timeout: 120,
  first: true,
  slow: false,
}

describe('search plan', () => {
  it('tries common settings first, once each, with 8 data bits and no flow control', () => {
    const base = {
      ...defaults.serial,
      dataBits: 7 as const,
      stopBits: 2 as const,
      flowControl: 'hardware' as const,
    }
    const lines = findLines({ rates: [250000, 115200, 9600, 9600], parities: ['even', 'none'] }, base)
    expect(lines.map((l) => [l.baudRate, l.parity])).toEqual([
      [9600, 'none'],
      [9600, 'even'],
      [115200, 'none'],
      [115200, 'even'],
      [250000, 'none'],
      [250000, 'even'],
    ])
    for (const l of lines) expect(l).toMatchObject({ dataBits: 8, stopBits: 2, flowControl: 'none' })
  })
  it('waits longer on slow lines and scales the estimate', () => {
    expect(replyTimeout(120, 1200)).toBe(258)
    expect(replyTimeout(120, 115200)).toBe(122)
    const one = findDuration(plan, defaults.serial, 1)
    expect(one).toBeGreaterThan(4 * 10 * 120)
    expect(findDuration(plan, defaults.serial, 3)).toBe(one * 3)
    // Twice the settings is all that a slow search has to repeat: 4 lines, 10 stations.
    expect(findDuration({ ...plan, slow: true }, defaults.serial, 1)).toBeGreaterThan(4 * (3000 + 10 * 500))
  })
  it.each([
    { rates: [] },
    { parities: [] },
    { start: 0 },
    { end: 248 },
    { start: 5, end: 4 },
    { timeout: 5 },
  ])('rejects %o', (change) => {
    expect(() => checkFind({ ...plan, ...change })).toThrow()
  })
})

describe('granted ports', () => {
  const fake = (info: SerialPortInfo) =>
    Object.assign(new EventTarget(), { getInfo: () => info }) as unknown as SerialPort
  const bluetooth = fake({ bluetoothServiceClassId: '1101' })
  const ch340 = fake({ usbVendorId: 0x1a86, usbProductId: 0x7523 })
  const twin = fake({ usbVendorId: 0x1a86, usbProductId: 0x7523 })
  function setup(ports: SerialPort[]) {
    const serial = Object.assign(new EventTarget(), { getPorts: async () => ports })
    vi.stubGlobal('navigator', { serial })
    return (next: SerialPort[], event: string) => {
      ports = next
      serial.dispatchEvent(new Event(event))
    }
  }
  it('prefers USB, selects a newly plugged port and falls back after unplugging', async () => {
    const change = setup([bluetooth, ch340])
    const list = new PortList(() => true)
    const names = () => list.state.read().items.map((p) => p.name)
    const selected = () => list.get(list.state.read().selected)
    await vi.waitFor(() => expect(selected()).toBe(ch340))
    expect(names()).toEqual(['蓝牙虚拟串口', 'CH34x 1A86:7523'])
    change([bluetooth, ch340, twin], 'connect')
    await vi.waitFor(() => expect(selected()).toBe(twin))
    expect(names()[2]).toBe('CH34x 1A86:7523 #2')
    change([bluetooth, ch340], 'disconnect')
    await vi.waitFor(() => expect(selected()).toBe(ch340))
  })
  it('keeps the selection while connected', async () => {
    const change = setup([ch340])
    const list = new PortList(() => false)
    await vi.waitFor(() => expect(list.state.read().items).toHaveLength(1))
    change([ch340, twin], 'connect')
    await vi.waitFor(() => expect(list.state.read().items).toHaveLength(2))
    expect(list.get(list.state.read().selected)).toBe(ch340)
  })
  it('does nothing without Web Serial', async () => {
    vi.stubGlobal('navigator', {})
    const list = new PortList(() => true)
    await list.refresh()
    expect(list.state.read()).toEqual({ items: [], selected: null })
  })
  it('names unknown adapters by their USB IDs', () => {
    expect(portName({ usbVendorId: 0x1234, usbProductId: 0xabcd })).toBe('USB 1234:ABCD')
    expect(portName({})).toBe('串口')
  })
  it('knows which rates the Mac driver cannot set on a CH340', () => {
    const ch340 = { usbVendorId: 0x1a86, usbProductId: 0x7523 }
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    expect([...baudOptions, ...extraBauds].filter((rate) => macRate(ch340, rate))).toEqual([921600])
    expect(macRate(ch340, 921600)).toBe(857143)
    expect(macRate({ usbVendorId: 0x10c4, usbProductId: 0xea60 }, 921600)).toBeUndefined()
    expect(macRate({}, 921600)).toBeUndefined()
    vi.stubGlobal('navigator', { platform: 'Win32' })
    expect(macRate(ch340, 921600)).toBeUndefined()
  })
  it('opens a granted port without asking again', async () => {
    const requestPort = vi.fn()
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', { serial: { requestPort } })
    const open = vi.fn(async () => {
      throw new DOMException('busy', 'NetworkError')
    })
    const port = Object.assign(new EventTarget(), { getInfo: () => ({}), open }) as unknown as SerialPort
    const adapter = new WebSerial(defaults.serial, { receive: vi.fn(), lost: vi.fn() }, port)
    await expect(adapter.connect()).rejects.toThrow('busy')
    expect(open).toHaveBeenCalledOnce()
    expect(requestPort).not.toHaveBeenCalled()
  })
})

describe('waiting for an operation that cannot be cancelled', () => {
  const never = new Promise<void>(() => {})
  it('returns, times out or follows the abort signal', async () => {
    const abort = new AbortController()
    expect(await within(Promise.resolve(3), 50, abort.signal, 'late')).toBe(3)
    await expect(within(never, 10, abort.signal, 'late')).rejects.toThrow('late')
    const waiting = within(never, 5000, abort.signal, 'late')
    await delay(1, abort.signal)
    abort.abort(Error('stopped'))
    await expect(waiting).rejects.toThrow('stopped')
    await expect(within(never, 5000, abort.signal, 'late')).rejects.toThrow('stopped')
  })
})
