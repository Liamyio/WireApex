import { exceptionText } from '../protocols/modbusRtu'
import type { Reply } from './scanner/slaves'

const code = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(2, '0')
/** Two digits are enough, and the text stays the same while the delay varies a little. */
const about = (ms: number) => `约 ${Number(ms.toPrecision(2))} ms`

/** What the result alone does not say. Short, so it fits a column of the export. */
export function describe({ result, stray, late, tx }: Reply) {
  if (result.kind === 'exception')
    return `异常码 ${code(result.code)} ${exceptionText[result.code] ?? '设备异常'}`
  if (result.kind === 'crc') return '应答的校验不对，数据可能已损坏'
  if (result.kind === 'ok') return ''
  if (late) return `设备${about(late)} 才回复，晚于超时`
  if (stray?.hex === tx) return '只收到自己发出的内容，设备没有应答'
  return stray ? `收到 ${stray.size} 字节，但不是有效应答` : '没有收到任何数据'
}

const MAX_TIMEOUT = 10000
/** A round timeout with room for a device that took this long. */
export const enoughTime = (ms: number) => Math.min(MAX_TIMEOUT, Math.ceil(ms / 50) * 100)

export const lateText = (ms: number) =>
  `设备${about(ms)} 才回复，晚于设定的超时。` +
  (enoughTime(ms) > ms ? `建议把超时改成 ${enoughTime(ms)} ms。` : `软件最多等 ${MAX_TIMEOUT} ms。`)

/** What the registers held when they were read back after writing. */
export function verdict({ request, check }: Reply) {
  if (!check) return undefined
  if (check.result.kind !== 'ok') return 'unread'
  const { values } = check.result
  return request.values.every((value, i) => value === values[i]) ? 'same' : 'different'
}

/** The same for the page, where there is room for advice. The heading already names an exception. */
export function explain(reply: Reply) {
  if (reply.check) {
    const { check } = reply
    const found = verdict(reply)
    if (found === 'same')
      return reply.result.kind === 'crc'
        ? '写入的应答校验不对，但读回来的值和写入的一致。'
        : '读回来的值和写入的一致。'
    if (found === 'different')
      return '设备里现在的值和写入的不同，见下表「读回」一列。可能没有写进去，也可能是设备自己改了它，请对照说明书。'
    return `没能读回来核对：${describe(check)}。${check.result.kind === 'exception' ? '这个地址可能只能写，不能读。' : ''}`
  }
  if (reply.result.kind === 'exception') return ''
  if (reply.unsure)
    return '收到的内容和发出的相同，可能是设备的应答，也可能只是线路的回显。请读一次寄存器核对。'
  return reply.late ? lateText(reply.late) : describe(reply)
}
