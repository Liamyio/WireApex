import type { Transport } from './types'

export interface BleProfile {
  service: string
  writeCharacteristic: string
  notifyCharacteristic: string
  withResponse: boolean
}
export type BleFactory = (profile: BleProfile) => Transport
