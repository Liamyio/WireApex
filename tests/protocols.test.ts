import { describe, expect, it } from 'vitest'
import { commandBytes, fromHex, hex, joinBytes, textEncoder } from '../src/protocols/raw'
import {
  containsWrite,
  crc16,
  decodeOrders,
  ReplyFramer,
  requestFrame,
  responseFrame,
  validCRC,
  withCRC,
  type Request,
} from '../src/protocols/modbusRtu'
import { checksumOf, crc32, withChecksum } from '../src/protocols/checksum'
import { VirtualBus } from '../src/protocols/virtualSlave'

const read: Request = { id: 1, fn: 3, address: 0, count: 2, values: [] }
const reg = (req: Partial<Request>) => ({ ...read, ...req })
const image = withCRC(Uint8Array.of(1, 3, 4, 0x41, 0xcc, 0, 0))
const exception = withCRC(Uint8Array.of(1, 0x83, 2))

describe('Raw', () => {
  it('keeps UTF-8 bytes and actual CR LF', () => {
    expect(hex(commandBytes({ input: '温度', eol: 'crlf', format: 'text', crc: false }))).toBe(
      'E6 B8 A9 E5 BA A6 0D 0A',
    )
  })
  it('accepts contiguous and prefixed hex without adding text EOL', () => {
    expect(hex(commandBytes({ input: '0x00, aa02 FF', eol: 'crlf', format: 'hex', crc: true }))).toBe(
      '00 AA 02 FF',
    )
  })
  it.each(['', 'f', '01 9', '0x', '00 %0', 'ab cd 00b'])('rejects %s', (x) =>
    expect(() => fromHex(x)).toThrow(),
  )
})

describe('checksums', () => {
  const digits = textEncoder.encode('123456789')
  it.each([
    ['none', ''],
    ['crc16', '37 4B'],
    ['sum', 'DD'],
    ['xor', '31'],
    ['crc8', 'F4'],
    ['crc32', '26 39 F4 CB'],
  ] as const)('%s appends the published check value, low byte first', (kind, expected) => {
    const data = withChecksum(digits, kind)
    expect(data.slice(0, 9)).toEqual(digits)
    expect(hex(data.slice(9))).toBe(expected)
  })
  it('goes on with a CRC32 over several blocks', () => {
    expect(crc32(digits.slice(4), crc32(digits.slice(0, 4)))).toBe(0xcbf43926)
  })
  it('reads the tick that earlier versions saved as CRC16', () => {
    expect([true, false, 'xor' as const].map((crc) => checksumOf({ crc }))).toEqual(['crc16', 'none', 'xor'])
  })
})

describe('CRC16-MODBUS and RTU encoding', () => {
  it('matches reference check value and little endian wire order', () => {
    expect(crc16(textEncoder.encode('123456789'))).toBe(0x4b37)
    expect(hex(requestFrame(read))).toBe('01 03 00 00 00 02 C4 0B')
    expect(hex(requestFrame(reg({ count: 1 })))).toBe('01 03 00 00 00 01 84 0A')
    expect(validCRC(fromHex('01 03 00 00 00 01 0A 84'))).toBe(false)
  })
  it('supports input, single and multiple register commands', () => {
    expect(hex(requestFrame(reg({ fn: 4 })).slice(0, -2))).toBe('01 04 00 00 00 02')
    expect(hex(requestFrame(reg({ fn: 6, address: 4, count: 1, values: [0x1234] })).slice(0, -2))).toBe(
      '01 06 00 04 12 34',
    )
    expect(hex(requestFrame(reg({ fn: 16, values: [100, 200] })).slice(0, -2))).toBe(
      '01 10 00 00 00 02 04 00 64 00 C8',
    )
  })
  it('honours 125 read / 123 write at boundaries', () => {
    expect(requestFrame(reg({ id: 247, count: 125, address: 65536 - 125 }))).toHaveLength(8)
    expect(requestFrame(reg({ fn: 16, count: 123, values: Array(123).fill(65535) }))).toHaveLength(255)
  })
  it.each<Partial<Request>>([
    { id: 0 },
    { id: 248 },
    { count: 126 },
    { count: 0 },
    { address: 65535 },
    { address: -1 },
    { fn: 6, count: 1, values: [-1] },
    { fn: 6, count: 1, values: [65536] },
    { fn: 16, count: 124, values: Array(124).fill(0) },
    { fn: 16, count: 1, values: [] },
  ])('disallows invalid frame %o', (patch) => {
    expect(() => requestFrame(reg(patch))).toThrow()
  })
})

describe('RTU stream and reply correlation', () => {
  it('identifies exceptions and validates CRC', () => {
    expect(responseFrame(exception, read)).toEqual({ kind: 'exception', code: 2 })
    const bad = image.slice()
    bad[4] ^= 4
    expect(responseFrame(bad, read)).toEqual({ kind: 'crc' })
  })
  it('rejects other IDs, wrong lengths, functions and wrong write echoes', () => {
    expect(responseFrame(image, reg({ id: 7 }))).toBeNull()
    expect(responseFrame(image, reg({ fn: 4 }))).toBeNull()
    expect(responseFrame(image, reg({ count: 1 }))).toBeNull()
    const write = reg({ fn: 6, count: 1, values: [23] })
    expect(responseFrame(requestFrame(write), { ...write, address: 1 })).toBeNull()
    expect(responseFrame(requestFrame(write), { ...write, values: [24] })).toBeNull()
  })
  it('recovers at all possible fragmentation boundaries with a garbage prefix', () => {
    for (let i = 1; i < image.length; i++) {
      const f = new ReplyFramer(read)
      expect(f.push(joinBytes(fromHex('a0 01 ff 7e'), image.slice(0, i)))).toBeUndefined()
      expect(f.push(image.slice(i))?.result).toEqual({ kind: 'ok', values: [0x41cc, 0] })
    }
  })
  it('handles glued garbage, truncated frames and CRC failures before a valid reply', () => {
    const broken = image.slice()
    broken[6] ^= 1
    const f = new ReplyFramer(read)
    expect(f.push(joinBytes(image.slice(0, 4), joinBytes(broken, image)))?.result.kind).toBe('ok')
    expect(new ReplyFramer(read).push(joinBytes(requestFrame(read), exception))?.result.kind).toBe(
      'exception',
    )
  })
})

describe('lines that return what is sent', () => {
  const write = reg({ fn: 6, address: 100, count: 1, values: [7] })
  const many = reg({ fn: 16, values: [1, 2] })
  const refusal = withCRC(Uint8Array.of(1, 0x86, 2))
  const own = requestFrame(write)

  it('skips the copy of a request, however it is cut into blocks, and reports it', () => {
    const frames = joinBytes(requestFrame(read), image)
    for (let i = 1; i < frames.length; i++) {
      const f = new ReplyFramer(read)
      const match = f.push(frames.slice(0, i)) ?? f.push(frames.slice(i))
      expect(match).toMatchObject({ result: { kind: 'ok' }, echoed: true, final: true })
    }
    expect(new ReplyFramer(read).push(image)).toMatchObject({ echoed: false, final: true })
  })
  it('does not take the copy alone for a damaged reply', () => {
    // The first bytes of these requests look like a reply that is complete but has a wrong sum.
    for (const request of [many, reg({ address: 0x0205, count: 1 })])
      for (const cut of [4, 7, 8]) {
        const f = new ReplyFramer(request)
        expect(f.push(requestFrame(request).slice(0, cut))).toBeUndefined()
        expect(f.push(requestFrame(request).slice(cut))).toBeUndefined()
      }
  })
  it('treats the first copy of 06 as uncertain until something follows', () => {
    const f = new ReplyFramer(write)
    expect(f.push(own)).toMatchObject({ result: { kind: 'ok', values: [7] }, echoed: false, final: false })
    expect(f.push(refusal)).toMatchObject({
      result: { kind: 'exception', code: 2 },
      echoed: true,
      final: true,
    })
    const both = new ReplyFramer(write)
    expect(both.push(own)?.final).toBe(false)
    expect(both.push(own)).toMatchObject({ result: { kind: 'ok' }, echoed: true, final: true })
    // The same in one block.
    expect(new ReplyFramer(write).push(joinBytes(own, refusal))?.result.kind).toBe('exception')
    expect(new ReplyFramer(write).push(joinBytes(own, own))).toMatchObject({ echoed: true, final: true })
    expect(new ReplyFramer(write).push(refusal)).toMatchObject({ echoed: false, final: true })
  })
  it('needs a second frame for 06 once the line is known to echo', () => {
    const f = new ReplyFramer(write, true)
    expect(f.push(own)).toBeUndefined()
    expect(f.push(own)).toMatchObject({ result: { kind: 'ok', values: [7] }, echoed: true, final: true })
    expect(new ReplyFramer(write, true).push(joinBytes(own, refusal))?.result.kind).toBe('exception')
  })
  it('lets a damaged frame after the copy win over the copy', () => {
    const damaged = refusal.slice()
    damaged[3] ^= 1
    expect(new ReplyFramer(write).push(joinBytes(own, damaged))).toMatchObject({
      result: { kind: 'crc' },
      final: false,
    })
  })
})

describe('virtual RTU wire round trips', () => {
  it('persists 06 and 10 in holding registers, with separate inputs', () => {
    const bus = new VirtualBus()
    const rpc = (req: Request) => responseFrame(bus.respond(requestFrame(req), 0)!, req)
    expect(rpc(reg({ fn: 16, values: [7, 8] }))).toEqual({ kind: 'ok', values: [7, 8] })
    expect(rpc(reg({ fn: 6, count: 1, values: [0xffff] }))).toEqual({ kind: 'ok', values: [65535] })
    expect(rpc(read)).toEqual({ kind: 'ok', values: [65535, 8] })
    expect(rpc(reg({ fn: 4 }))).toEqual({ kind: 'ok', values: [0x41c8, 0] })
  })
  it('distinguishes silence from an invalid register on an existing station', () => {
    const bus = new VirtualBus()
    expect(bus.respond(requestFrame(reg({ id: 2 })), 0)).toBeUndefined()
    expect(bus.respond(fromHex('01 03 00 00 00 02 00 00'), 0)).toBeUndefined()
    const req = reg({ id: 7 })
    expect(responseFrame(bus.respond(requestFrame(req), 0)!, req)).toEqual({ kind: 'exception', code: 2 })
    expect(bus.respond(requestFrame(reg({ address: 64 })), 0)).toEqual(exception)
  })
})

describe('byte orders', () => {
  it('maps each permutation, including signed and unsigned high words', () => {
    const rows = decodeOrders(0x81ff, 0x1234)
    expect(rows.map((row) => row.order)).toEqual(['ABCD', 'CDAB', 'BADC', 'DCBA'])
    expect(rows.map((row) => row.uint16)).toEqual([0x81ff, 0x1234, 0xff81, 0x3412])
    expect(rows.map((row) => row.int32)).toEqual([0x81ff1234 | 0, 0x123481ff, 0xff813412 | 0, 0x3412ff81])
    expect(rows[0].int16).toBe(-32257)
  })
  it('decodes IEEE 754 and missing words without padding user data', () => {
    expect(decodeOrders(0x41cc, 0)[0].float32).toBe(25.5)
    expect(decodeOrders(0x4148, 0)[0].float32).toBe(12.5)
    expect(decodeOrders(0xffff)[0]).toMatchObject({ int16: -1, uint16: 65535, int32: null, float32: null })
    expect(decodeOrders(0xffff)[1].int16).toBeNull()
  })
})

describe('raw write awareness', () => {
  it('recognizes batched writes without classifying a read of address 0x0610 as a write', () => {
    const a = requestFrame({ ...read, address: 0x0610 })
    const b = requestFrame({ ...read, fn: 16, values: [3, 4] })
    expect(containsWrite(a)).toBe(false)
    expect(containsWrite(b)).toBe(true)
    expect(containsWrite(joinBytes(a, b))).toBe(true)
  })
})
