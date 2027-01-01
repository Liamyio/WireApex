export interface BleUartCodec {
  fragment(bytes: Uint8Array, mtu: number): Uint8Array[]
  push(notification: Uint8Array): Uint8Array[]
}
