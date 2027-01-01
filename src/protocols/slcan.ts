export interface CanFrame {
  id: number
  extended: boolean
  rtr: boolean
  payload: Uint8Array
  timestamp?: number
}
export interface SlcanCodec {
  encode(frame: CanFrame): Uint8Array
  push(chunk: Uint8Array): CanFrame[]
}
