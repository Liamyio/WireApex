import type { Packet } from '../wire'

export type Kind = 'mock' | 'serial' | 'ws'
export interface MockConfig {
  mode: 'wave' | 'modbus' | 'shell'
  deviceBaud: number
  format: 'csv' | 'kv'
  hz: number
}
export interface Config {
  kind: Kind
  serial: Required<Pick<SerialOptions, 'baudRate' | 'dataBits' | 'parity' | 'stopBits' | 'flowControl'>>
  mock: MockConfig
  url: string
}
export const defaults: Config = {
  kind: 'serial',
  serial: { baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none' },
  mock: { mode: 'wave', deviceBaud: 115200, format: 'kv', hz: 25 },
  url: '',
}
/** Control lines of the serial port, true when asserted. */
export interface Signals {
  dtr: boolean
  rts: boolean
}
export interface Sink {
  receive: (bytes: Uint8Array, textMessage?: boolean) => void
  lost: (message: string) => void
}
export interface Transport {
  readonly label: string
  connect(): Promise<void>
  disconnect(): Promise<void>
  write(packet: Packet): Promise<void>
  setSignals?(signals: Signals): Promise<void>
  /** With `sample`, the rate is only tried out for a moment. */
  setBaud?(rate: number, sample?: boolean): Promise<void>
  /** For trying out settings one after the other. */
  setLine?(line: Pick<Config['serial'], 'baudRate' | 'parity'>): Promise<void>
}
