// Shared byte contract. The transport has no dependency on protocol codecs or the worker.
export type Direction = 'RX' | 'TX'
export type Format = 'text' | 'hex'
export interface Packet {
  data: Uint8Array<ArrayBuffer>
  format: Format
}
export const textEncoder = new TextEncoder()
