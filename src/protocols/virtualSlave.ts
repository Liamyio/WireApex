import { split, validCRC, withCRC, word } from './modbusRtu'

// Lives in the worker. Registers survive baud switches, and reset for a new session.
export class VirtualBus {
  private banks = [
    { id: 1, base: 0, data: new Uint16Array(64) },
    { id: 7, base: 100, data: new Uint16Array(16) },
  ]
  constructor() {
    for (const bank of this.banks) {
      bank.data.set([0x41cc, 0, 0x42f0, 0, 0xfffa, 1200, 3300, 1])
    }
  }

  respond(data: Uint8Array, now: number) {
    if (data.length < 4 || !validCRC(data)) return
    const [id, fn] = data
    const station = this.banks.find((b) => b.id === id)
    if (!station) return
    const fail = (code: number) => withCRC(Uint8Array.of(id, fn | 128, code))
    if (![3, 4, 6, 16].includes(fn)) return fail(1)
    if (data.length < 8 || (fn !== 16 && data.length !== 8)) return fail(3)
    const at = word(data, 2) - station.base
    const count = fn === 6 ? 1 : word(data, 4)
    if (!count || count > (fn === 16 ? 123 : 125)) return fail(3)
    if (fn === 16 && (data.length !== count * 2 + 9 || data[6] !== count * 2)) return fail(3)
    if (at < 0 || at + count > station.data.length) return fail(2)
    if (fn === 3 || fn === 4) {
      const regs = Array.from(station.data.slice(at, at + count))
      if (fn === 4) {
        const input = new DataView(new ArrayBuffer(8))
        input.setFloat32(0, 25 + 2 * Math.sin(now / 1500))
        input.setFloat32(4, 48 + 10 * Math.cos(now / 2000))
        for (let index = 0; index < count; index++) {
          const addr = at + index
          regs[index] = addr < 4 ? input.getUint16(addr * 2) : (Math.floor(now / 100) + addr) & 65535
        }
      }
      return withCRC(Uint8Array.of(id, fn, count * 2, ...regs.flatMap(split)))
    }
    if (fn === 6) station.data[at] = word(data, 4)
    else for (let i = 0; i < count; i++) station.data[at + i] = word(data, 7 + i * 2)
    return withCRC(data.slice(0, 6))
  }
}
