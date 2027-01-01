declare global {
  // Not in the TypeScript DOM library yet. Only Chromium browsers have it.
  var showDirectoryPicker:
    ((options: { mode: 'readwrite'; id: string }) => Promise<FileSystemDirectoryHandle>) | undefined
}
import { BRAND } from '../brand'
import type { LogEntry } from '../workers/messages'
import { errorMessage, Store } from './store'

export type RecordFormat = 'text' | 'hex' | 'both'
export interface RecordState {
  active: boolean
  folder: string
  rows: number
  bytes: number
  files: number
  /** When everything received so far was last safely in the file. */
  saved: number
}
// A file only changes on disk when it is closed, and appending copies the file first. New files keep
// that copy small, and the pause between two saves grows with the size.
const FILE_LIMIT = 16 * 1024 * 1024
const COPY_RATE = 100 * 1024
const MIN_PAUSE = 5000
const FLUSH_SIZE = 1024 * 1024
const MAX_QUEUE = 64 * 1024 * 1024

export const recorderAvailable = () => typeof globalThis.showDirectoryPicker === 'function'

const two = (n: number, size = 2) => String(n).padStart(size, '0')
export function fullTime(ms: number) {
  const d = new Date(ms)
  const day = [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join('-')
  const clock = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => two(n)).join(':')
  return `${day} ${clock}.${two(d.getMilliseconds(), 3)}`
}
export function recordLine(row: LogEntry, format: RecordFormat) {
  const start = fullTime(row.time)
  if (row.dir === 'mark') return `${start}  --  ${row.text}\r\n`
  const body = format === 'both' ? `${row.text}  |  ${row.hex}` : row[format]
  return `${start}  ${row.dir}  ${body}\r\n`
}

/** Writes every row to files in a folder the user picked. Never starts by itself. */
export class Recorder {
  readonly state = new Store<RecordState>({
    active: false,
    folder: '',
    rows: 0,
    bytes: 0,
    files: 0,
    saved: 0,
  })
  private dir?: FileSystemDirectoryHandle
  private format: RecordFormat = 'text'
  private base = ''
  private size = 0
  private queue: string[] = []
  private queued = 0
  private savedAt = 0
  private timer?: ReturnType<typeof setInterval>
  private saving?: Promise<void>

  constructor(private onError: (message: string) => void) {}

  /** Opens the browser's folder chooser. Must be called directly from a click. */
  async start(format: RecordFormat) {
    if (this.state.read().active) return
    if (!recorderAvailable()) throw Error('此浏览器不能直接写入文件夹，请使用桌面 Chrome 或 Edge')
    const dir = await globalThis.showDirectoryPicker!({ mode: 'readwrite', id: 'bwl-logs' })
    this.dir = dir
    this.format = format
    this.base = `${BRAND}-${fullTime(Date.now()).slice(0, 19).replace(/[-:]/g, '').replace(' ', '-')}`
    this.queue = []
    this.queued = this.size = 0
    this.state.set({ active: true, folder: dir.name, rows: 0, bytes: 0, files: 1, saved: 0 })
    this.add(`${fullTime(Date.now())}  --  开始记录\r\n`)
    // Writing at once shows a missing permission or a full disk while the user is still looking.
    await this.save()
    if (this.state.read().active) this.timer = setInterval(() => this.tick(), 1000)
  }
  private add(line: string) {
    this.queue.push(line)
    this.queued += line.length
  }
  push(rows: LogEntry[]) {
    const s = this.state.read()
    if (!s.active) return
    for (const row of rows) this.add(recordLine(row, this.format))
    this.state.patch({ rows: s.rows + rows.length })
    if (this.queued > MAX_QUEUE) this.fail('磁盘写入太慢，已停止存文件')
    else if (this.queued > FLUSH_SIZE) void this.save()
  }
  private tick() {
    const pause = Math.max(MIN_PAUSE, (this.size / COPY_RATE) * 1000)
    if (this.queued && Date.now() - this.savedAt >= pause) void this.save()
  }
  save() {
    return (this.saving ??= this.write().finally(() => (this.saving = undefined)))
  }
  private async write() {
    if (!this.queued || !this.dir) return
    const lines = this.queue
    this.queue = []
    this.queued = 0
    try {
      let { files } = this.state.read()
      if (this.size >= FILE_LIMIT) {
        files++
        this.size = 0
      }
      const file = await this.dir.getFileHandle(`${this.base}-${two(files, 3)}.txt`, { create: true })
      const data = new Blob([this.size ? '' : '\uFEFF', ...lines])
      const out = await file.createWritable({ keepExistingData: this.size > 0 })
      if (this.size) await out.seek(this.size)
      await out.write(data)
      await out.close()
      this.size += data.size
      this.savedAt = Date.now()
      const { bytes } = this.state.read()
      this.state.patch({ files, bytes: bytes + data.size, saved: this.savedAt })
    } catch (err) {
      this.fail(`存文件失败，已停止 · ${errorMessage(err)}`)
    }
  }
  private fail(message: string) {
    if (!this.state.read().active) return
    this.end()
    this.onError(message)
  }
  private end() {
    clearInterval(this.timer)
    this.state.patch({ active: false })
  }
  async stop() {
    if (!this.state.read().active) return
    this.add(`${fullTime(Date.now())}  --  停止记录\r\n`)
    this.end()
    // A save that is already running took only the rows before it.
    await this.saving
    await this.save()
  }
}
