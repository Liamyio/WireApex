import { crc16 } from './modbusRtu'
import { joinBytes, type Checksum, type Command } from './raw'

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1
  return n
})
/** The one of zip files and Ethernet. Pass the last result to go on with more data. */
export function crc32(data: Uint8Array, last = 0) {
  let crc = ~last
  for (const byte of data) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8)
  return ~crc >>> 0
}
/** Polynomial 0x07, starting from 0, as in SMBus. */
export function crc8(data: Uint8Array) {
  let crc = 0
  for (const byte of data) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = crc & 128 ? ((crc << 1) & 255) ^ 7 : crc << 1
  }
  return crc
}

/** Size in bytes and value. More than one byte goes out with the low byte first. */
const kinds: Record<Exclude<Checksum, 'none'>, [number, (data: Uint8Array) => number]> = {
  crc16: [2, crc16],
  sum: [1, (data) => data.reduce((sum, byte) => (sum + byte) & 255, 0)],
  xor: [1, (data) => data.reduce((all, byte) => all ^ byte, 0)],
  crc8: [1, crc8],
  crc32: [4, crc32],
}
export const checksums = ['none', ...Object.keys(kinds)] as Checksum[]
export const checksumOf = ({ crc }: Pick<Command, 'crc'>): Checksum =>
  crc === true ? 'crc16' : crc || 'none'

export function withChecksum(data: Uint8Array<ArrayBuffer>, kind: Checksum) {
  if (kind === 'none') return data
  const [size, calculate] = kinds[kind]
  const value = calculate(data)
  return joinBytes(
    data,
    Uint8Array.from({ length: size }, (_, i) => value >>> (8 * i)),
  )
}
