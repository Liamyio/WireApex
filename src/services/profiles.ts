import { BRAND, FORMER_NAME } from '../brand'
import type { ReplyRule } from '../protocols/autoReply'
import { compileRule, MAX_RULES } from '../protocols/autoReply'
import { checksums } from '../protocols/checksum'
import { eol, type Command } from '../protocols/raw'
import { compileStep, MAX_STEPS, type Step } from '../protocols/sequence'
import { orders } from '../protocols/modbusRtu'
import { checkPoint, MAX_POINTS, pointTypes, type MonitorPlan, type Point } from './monitor'

/** Settings come from files and local storage, so every field is checked before use. */
type Loose = Record<string, unknown>
const object = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Loose) : {})
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
const pick = <T extends string>(v: unknown, options: readonly T[]) =>
  options.includes(v as T) ? (v as T) : options[0]
const number = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback)
const formats = ['text', 'hex'] as const
const modes = ['equal', 'start', 'contains'] as const
let serial = 0
export const newId = () => `${Date.now().toString(36)}-${(++serial).toString(36)}`

function readCommand(value: unknown): Command {
  const v = object(value)
  return {
    format: pick(v.format, formats),
    input: text(v.input, 4000),
    eol: pick(v.eol, Object.keys(eol) as (keyof typeof eol)[]),
    crc: v.crc === true ? 'crc16' : pick(v.crc, checksums),
  }
}

export function readRules(value: unknown): ReplyRule[] {
  if (!Array.isArray(value)) throw Error('文件里没有自动应答规则')
  if (value.length > MAX_RULES) throw Error(`最多 ${MAX_RULES} 条规则`)
  return value.map((item, i) => {
    const v = object(item)
    const rule: ReplyRule = {
      id: newId(),
      on: v.on !== false,
      name: text(v.name, 32),
      format: pick(v.format, formats),
      mode: pick(v.mode, modes),
      match: text(v.match, 2000),
      matchCrc: v.matchCrc === true,
      reply: readCommand(v.reply),
      delay: number(v.delay, 0),
    }
    try {
      compileRule(rule)
    } catch (err) {
      throw Error(`第 ${i + 1} 条规则有误：${(err as Error).message}`)
    }
    return rule
  })
}

export function readSteps(value: unknown): Step[] {
  if (!Array.isArray(value)) throw Error('文件里没有要依次发送的指令')
  if (value.length > MAX_STEPS) throw Error(`最多 ${MAX_STEPS} 条指令`)
  return value.map((item, i) => {
    const v = object(item)
    const step: Step = {
      id: newId(),
      on: v.on !== false,
      command: readCommand(v.command),
      format: pick(v.format, formats),
      mode: pick(v.mode, modes),
      match: text(v.match, 2000),
      wait: number(v.wait, 0),
    }
    try {
      compileStep(step)
    } catch (err) {
      throw Error(`第 ${i + 1} 条指令有误：${(err as Error).message}`)
    }
    return step
  })
}

export type MonitorSettings = Record<'station' | 'interval' | 'timeout', string> & {
  fn: MonitorPlan['fn']
  points: Point[]
}
export const monitorDefaults: MonitorSettings = {
  station: '1',
  fn: 3,
  interval: '1000',
  timeout: '500',
  points: [],
}
export function readMonitor(value: unknown): MonitorSettings {
  const v = object(value)
  if (!Array.isArray(v.points)) throw Error('文件里没有数据监控配置')
  if (v.points.length > MAX_POINTS) throw Error(`最多监控 ${MAX_POINTS} 项数据`)
  const field = (key: 'station' | 'interval' | 'timeout') => text(v[key], 12) || monitorDefaults[key]
  return {
    station: field('station'),
    interval: field('interval'),
    timeout: field('timeout'),
    fn: v.fn === 4 ? 4 : 3,
    points: v.points.map((item, i) => {
      const p = object(item)
      const point: Point = {
        id: newId(),
        name: text(p.name, 32),
        address: number(p.address, -1),
        type: pick(p.type, Object.keys(pointTypes) as (keyof typeof pointTypes)[]),
        order: pick(p.order, Object.keys(orders) as (keyof typeof orders)[]),
        scale: number(p.scale, 1),
        unit: text(p.unit, 12),
        ...(typeof p.plot === 'boolean' ? { plot: p.plot } : {}),
      }
      try {
        checkPoint(point)
      } catch (err) {
        throw Error(`第 ${i + 1} 项数据有误：${(err as Error).message}`)
      }
      return point
    }),
  }
}

type Kind = 'auto-reply' | 'monitor' | 'sequence'
export function profileText(kind: Kind, data: unknown) {
  return JSON.stringify({ app: BRAND, kind, version: 1, data }, null, 2)
}
export function parseProfile(kind: Kind, source: string): unknown {
  let file: Loose
  try {
    file = object(JSON.parse(source))
  } catch {
    throw Error('文件不是有效的 JSON')
  }
  if ((file.app !== BRAND && file.app !== FORMER_NAME) || file.kind !== kind)
    throw Error(`这不是对应的 ${BRAND} 配置文件`)
  if (file.version !== 1) throw Error('配置文件版本不受支持')
  return file.data
}
