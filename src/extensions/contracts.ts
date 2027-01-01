import type { Direction } from '../wire'

export interface FrameEvent {
  time: number
  direction: Direction
  bytes: Uint8Array
}
export interface FrameObserver {
  onFrame(frame: FrameEvent): void
}
export interface ReplaySource {
  seek(ms: number): void
  frames(): AsyncIterable<FrameEvent>
}
export interface ByteRange {
  event: FrameEvent
  start: number
  end: number
}
export interface WaveCursor {
  channel: string
  time: number
  value: number
}
export interface TimingLane {
  request: FrameEvent
  response?: FrameEvent
}
