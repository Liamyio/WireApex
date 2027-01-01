import type { Sink, Transport } from './types'

export interface BridgeConfig {
  protocol: 'tcp' | 'udp'
  host: string
  port: number
}
export interface DesktopAdapter {
  openBridge(config: BridgeConfig, sink: Sink): Promise<Transport>
  saveFile(name: string, contents: Blob): Promise<void>
}
