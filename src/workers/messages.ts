import type { Command } from '../protocols/raw'
import type { Span } from '../protocols/ansi'
import type { Encoding } from '../protocols/encoding'
import type { Packet, Direction } from '../wire'
import type { ReplyMatch, Request } from '../protocols/modbusRtu'
import type { CompiledRule } from '../protocols/autoReply'
import type { Match, Score } from '../services/scanner/baud'
import type { PlotValue } from '../services/monitor'
import type { WaveSnapshot } from './waves'

export interface LogEntry {
  id: number
  time: number
  /** A mark is a note of the workbench itself, such as a lost connection. */
  dir: Direction | 'mark'
  text: string
  spans?: Span[]
  hex: string
  size: number
  /** Received text. An 'open' row ends within a line, so a character may continue in the next. */
  stream?: 'open' | 'end'
  /** WebSocket text messages are UTF-8, whatever the device encoding is. */
  utf8?: boolean
}

export interface Calls {
  encode: [Command, Packet & { containsWrite: boolean }]
  frame: [Request, Packet]
  simulate: [{ data: Uint8Array; corrupt: boolean }, Uint8Array<ArrayBuffer> | undefined]
  measure: [Match | undefined, Score]
  wave: [{ span: number; width: number; ended: boolean }, WaveSnapshot]
}
export type CallKey = keyof Calls
export type Input =
  | { type: 'call'; id: number; key: CallKey; body: Calls[CallKey][0] }
  | { type: 'bytes'; dir: Direction; textMessage?: boolean; data: Uint8Array<ArrayBuffer>; time: number }
  | { type: 'reset' | 'clear' | 'sample' | 'disarm' | 'resetWave' | 'stopSample' | 'boundary' | 'unlisten' }
  /** A copy of `command` does not count as a match. */
  | { type: 'listen'; token: number; rules: CompiledRule[]; command?: Uint8Array }
  /** The monitor starts and will draw these. Curves of an earlier run that are not among them go. */
  | { type: 'plot'; names: string[] }
  | { type: 'values'; values: PlotValue[]; time: number }
  | { type: 'encoding'; encoding: Encoding }
  | { type: 'hold'; on: boolean }
  | { type: 'mark'; text: string; time: number }
  /** `echo` tells that this line is known to return what is sent. */
  | { type: 'expect'; token: number; request: Request; echo: boolean }
  /** Stops looking for the reply to this request, which can still arrive after `disarm`. */
  | { type: 'forget'; token: number }
export type Output =
  | { type: 'return'; id: number; value?: Calls[CallKey][1]; error?: string }
  | ({ type: 'answer'; token: number; rx: string } & Omit<ReplyMatch, 'frame'>)
  | { type: 'matched'; token: number; index: number; echoing: boolean }
  | { type: 'logs'; generation: number; rows: LogEntry[] }
