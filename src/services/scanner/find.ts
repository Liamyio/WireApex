import type { Config } from '../../transports/types'
import { uint } from '../../protocols/raw'

export type Line = Config['serial']
export const findRates = [9600, 115200, 19200, 38400, 4800, 57600, 2400, 1200]
export const findParities: readonly (readonly [ParityType, string])[] = [
  ['none', '无校验'],
  ['even', '偶校验'],
  ['odd', '奇校验'],
]
export interface FindPlan {
  /** Granted serial ports to try, in order. Ignored by Mock. */
  ports: number[]
  rates: number[]
  parities: ParityType[]
  start: number
  end: number
  timeout: number
  /** Stop after the first line setting that yields a device. Its other stations are still checked. */
  first: boolean
  /** Wait longer everywhere, for slow devices and for boards that restart when the port is opened. */
  slow: boolean
}
export interface Hit {
  port: number | null
  name: string
  line: Line
  id: number
  ms: number
}
export interface FindState {
  step: number
  total: number
  current: string
  hits: Hit[]
  skipped: string[]
  outcome: 'running' | 'done' | 'stopped'
}

/** Waiting times: after (re)opening a port, for each station, and once more after the last station. */
export const pace = ({ timeout, slow }: Pick<FindPlan, 'timeout' | 'slow'>) =>
  slow ? { settle: 2000, timeout: Math.max(timeout, 500), rest: 1000 } : { settle: 200, timeout, rest: 500 }
export const lineText = (l: Line) => `${l.baudRate} · ${l.dataBits}${l.parity[0].toUpperCase()}${l.stopBits}`

/** RTU always has 8 data bits. Hardware flow control could block a probe forever. */
export function findLines(plan: Pick<FindPlan, 'rates' | 'parities'>, base: Line): Line[] {
  const rank = <T>(order: readonly T[], list: T[]) =>
    [...new Set(list)].sort((a, b) => {
      const [i, j] = [order.indexOf(a), order.indexOf(b)]
      return (i < 0 ? order.length : i) - (j < 0 ? order.length : j)
    })
  const parities = rank(
    findParities.map(([p]) => p),
    plan.parities,
  )
  return rank(findRates, plan.rates).flatMap((baudRate) =>
    parities.map((parity) => ({
      ...base,
      baudRate,
      parity,
      dataBits: 8 as const,
      flowControl: 'none' as const,
    })),
  )
}

/** The 8 byte request and 7 byte reply take 140 ms at 1200 bps, so the wait grows on slow lines. */
export const replyTimeout = (timeout: number, baudRate: number) =>
  timeout + Math.ceil((15 * 11 * 1000) / baudRate)

export function checkFind(plan: FindPlan) {
  if (!plan.rates.length) throw Error('请至少选择一个波特率')
  if (!plan.parities.length) throw Error('请至少选择一种校验方式')
  for (const rate of plan.rates) uint('波特率', rate, 1, 12000000)
  uint('起始站号', plan.start, 1, 247)
  uint('结束站号', plan.end, plan.start, 247)
  uint('等待时间', plan.timeout, 20, 10000)
}

/** Upper bound in ms, reached when nothing answers. */
export function findDuration(plan: FindPlan, base: Line, ports: number) {
  const stations = plan.end - plan.start + 1
  const { settle, timeout, rest } = pace(plan)
  return findLines(plan, base).reduce(
    (sum, l) => sum + ports * (settle + rest + 50 + stations * (replyTimeout(timeout, l.baudRate) + 5)),
    0,
  )
}
