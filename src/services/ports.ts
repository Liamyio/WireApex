import { portName } from '../transports/webSerial'
import { Store } from './store'

export interface PortItem {
  id: number
  name: string
  usb: boolean
}
export interface PortState {
  items: PortItem[]
  selected: number | null
}

/** Serial ports this site may already use. Browsers only reveal ports the user has granted.
 * Kept in memory only, so no device identity is written to storage. */
export class PortList {
  readonly state = new Store<PortState>({ items: [], selected: null })
  private ports = new Map<number, SerialPort>()
  private ids = new WeakMap<SerialPort, number>()
  private next = 1
  private loaded = false

  /** `idle` tells whether a newly plugged port may become the selected one. */
  constructor(private idle: () => boolean) {
    const serial = globalThis.navigator?.serial as Partial<Serial> | undefined
    const refresh = () => void this.refresh()
    serial?.addEventListener?.('connect', refresh)
    serial?.addEventListener?.('disconnect', refresh)
    refresh()
  }

  async refresh() {
    try {
      this.update((await (navigator.serial as Partial<Serial> | undefined)?.getPorts?.()) ?? [])
    } catch {
      this.update([])
    }
  }
  private update(ports: SerialPort[]) {
    const before = new Set(this.ports.keys())
    this.ports = new Map(
      ports.map((port) => {
        const id = this.ids.get(port) ?? this.next++
        this.ids.set(port, id)
        return [id, port]
      }),
    )
    const seen = new Map<string, number>()
    const items = [...this.ports].map(([id, port]) => {
      const info = port.getInfo()
      const base = portName(info)
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      return { id, name: n > 1 ? `${base} #${n}` : base, usb: info.usbVendorId !== undefined }
    })
    let { selected } = this.state.read()
    const added = this.loaded && this.idle() ? items.find((p) => !before.has(p.id)) : undefined
    if (added) selected = added.id
    else if (selected === null || !this.ports.has(selected))
      selected = (items.find((p) => p.usb) ?? items[0])?.id ?? null
    this.loaded = true
    this.state.set({ items, selected })
  }
  /** The port to use after `device` was unplugged. A browser may hand out a new object for the same
   * adapter. That one is only trusted when no other adapter of the same model was around. */
  async returned(device: SerialPort, others: SerialPort[]) {
    await this.refresh()
    const list = [...this.ports.values()]
    if (list.includes(device) && (device as { connected?: boolean }).connected !== false) return device
    const model = (port: SerialPort) => JSON.stringify(port.getInfo())
    if (others.some((port) => model(port) === model(device))) return undefined
    const same = list.filter((port) => port !== device && model(port) === model(device))
    return same.length === 1 ? same[0] : undefined
  }
  except(device: SerialPort) {
    return [...this.ports.values()].filter((port) => port !== device)
  }
  select(id: number) {
    if (this.ports.has(id)) this.state.patch({ selected: id })
  }
  get(id: number | null) {
    return id === null ? undefined : this.ports.get(id)
  }
  /** Opens the browser's chooser. Must be called directly from a click. */
  async request() {
    const port = await navigator.serial.requestPort()
    await this.adopt(port)
  }
  async adopt(port: SerialPort) {
    await this.refresh()
    const id = this.ids.get(port)
    if (id !== undefined) this.select(id)
  }
}
