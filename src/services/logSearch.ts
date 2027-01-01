import type { LogEntry } from '../workers/messages'
import type { Span, TextStyle } from '../protocols/ansi'
import type { Format } from '../wire'

export interface LogQuery {
  text: string
  dir: 'all' | 'RX' | 'TX'
  /** Hide everything else instead of only marking the matches. */
  only: boolean
}
export const noQuery: LogQuery = { text: '', dir: 'all', only: true }

/** Ignores upper and lower case. HEX may be typed with or without spaces. */
export function searchPattern(text: string, format: Format) {
  let source = text
  if (format === 'hex') {
    const digits = text.replace(/0x|[\s,，]/gi, '')
    source = digits.match(/.{1,2}/g)?.join(' ') ?? ''
  }
  if (!source) return undefined
  return new RegExp(source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
}
export function matchRow(row: LogEntry, query: LogQuery, pattern: RegExp | undefined, format: Format) {
  if (query.dir !== 'all' && row.dir !== query.dir) return false
  if (!pattern) return true
  pattern.lastIndex = 0
  return pattern.test(row.dir === 'mark' ? row.text : row[format])
}
export function filterRows(rows: LogEntry[], query: LogQuery, format: Format) {
  const pattern = searchPattern(query.text, format)
  if (!pattern && query.dir === 'all') return rows
  return rows.filter((row) => matchRow(row, query, pattern, format))
}

export interface Piece {
  text: string
  style?: TextStyle
  hit: boolean
}
/** Cuts one row where the colour or a match begins or ends. */
export function pieces(text: string, spans: Span[] = [], pattern?: RegExp): Piece[] {
  const hits: [number, number][] = []
  if (pattern) for (const m of text.matchAll(pattern)) hits.push([m.index, m.index + m[0].length])
  if (!hits.length && !spans.length) return [{ text, hit: false }]
  const cuts = new Set([0, text.length, ...hits.flat(), ...spans.flatMap((s) => [s.at, s.end])])
  const edges = [...cuts].sort((a, b) => a - b)
  return edges.slice(1).map((end, i) => {
    const at = edges[i]
    return {
      text: text.slice(at, end),
      style: spans.find((s) => s.at <= at && end <= s.end)?.style,
      hit: hits.some(([from, to]) => from <= at && end <= to),
    }
  })
}
