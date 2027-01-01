import { compileMatch, matchesRule, trimEnd, type CompiledRule, type MatchMode } from './autoReply'
import type { Encoding } from './encoding'
import { commandBytes, uint, type Command, type Format } from './raw'

export interface Step {
  id: string
  on: boolean
  command: Command
  /** What must arrive before the next step. Empty when a pause is enough. */
  format: Format
  mode: MatchMode
  match: string
  /** How long to wait for it at most, or how long the pause is, in ms. */
  wait: number
}
export const MAX_STEPS = 100
const MAX_WAIT = 600000

export function compileStep(step: Step, encoding: Encoding = 'utf-8'): CompiledRule | undefined {
  commandBytes(step.command, encoding)
  uint('等待时间', step.wait, 20, MAX_WAIT)
  return step.match.trim() ? compileMatch({ ...step, matchCrc: false }, encoding) : undefined
}
/** Many modules repeat a command before they answer it. A command like AT+CWJAP="BOOKS" contains the
 * OK that is waited for, so its copy must not count, unless the copy itself is expected. */
export function copyToSkip({ command }: Step, data: Uint8Array, rule: CompiledRule) {
  if (!matchesRule(rule, data) || matchesRule({ ...rule, mode: 'equal' }, data)) return undefined
  // The line ending may come back changed.
  return command.format === 'text' ? trimEnd(data) : data
}
