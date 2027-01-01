import { describe, expect, it } from 'vitest'
import { Responder } from '../src/protocols/autoReply'
import { fromHex, textEncoder } from '../src/protocols/raw'
import { compileStep, copyToSkip, type Step } from '../src/protocols/sequence'
import { parseProfile, profileText, readSteps } from '../src/services/profiles'

const step = ({ input = 'AT', ...v }: Partial<Step> & { input?: string } = {}): Step => ({
  id: 's',
  on: true,
  command: { format: 'text', input, eol: 'crlf', crc: 'none' },
  format: 'text',
  mode: 'contains',
  match: 'OK',
  wait: 1000,
  ...v,
})
const utf8 = (s: string) => textEncoder.encode(s)
const HEX = { format: 'hex', input: '01 03 00 00 00 01 84 0A', eol: 'none', crc: 'none' } as const

/** Whether the received blocks count as the answer to the command. */
function answered(v: Step, sent: Uint8Array, ...blocks: Uint8Array[]) {
  const rule = compileStep(v)!
  let hits = 0
  const responder = new Responder([rule], () => hits++, copyToSkip(v, sent, rule))
  for (const block of blocks) responder.feed(block)
  responder.end()
  responder.stop()
  return hits > 0
}

describe('a step of the command sequence', () => {
  it('waits for a reply, or only pauses', () => {
    expect(compileStep(step())).toMatchObject({ mode: 'contains', text: 'OK' })
    expect(compileStep(step({ match: '  ' }))).toBeUndefined()
  })
  it.each([
    [{ input: '' }, '发送内容'],
    [{ wait: 10 }, '等待时间'],
    [{ wait: NaN }, '等待时间'],
    [{ format: 'hex' as const, match: 'OK' }, 'HEX'],
  ])('refuses %o', (v, message) => expect(() => compileStep(step(v))).toThrow(message))

  it('is not answered by the copy of its own command', () => {
    const join = step({ input: 'AT+CWJAP="BOOKS","12345678"' })
    const sent = utf8('AT+CWJAP="BOOKS","12345678"\r\n')
    expect(answered(join, sent, utf8('AT+CWJAP="BOOKS","12345678"\r\r\n'))).toBe(false)
    expect(answered(join, sent, utf8('root@board:~# AT+CWJAP="BOOKS","12345678"\r\n'))).toBe(false)
    expect(answered(join, sent, utf8('AT+CWJAP="BOOKS","12345678"\r\r\n'), utf8('OK\r\n'))).toBe(true)
    // Without line endings the copy and the answer come as one.
    const short = step({ command: { ...join.command, input: 'BOOK?', eol: 'none' } })
    expect(answered(short, utf8('BOOK?'), utf8('BOOK?'))).toBe(false)
    expect(answered(short, utf8('BOOK?'), utf8('BOOK?OK'))).toBe(true)
  })
  it('accepts the copy when exactly that is expected', () => {
    const loop = step({ input: 'HELLO', match: 'HELLO' })
    expect(answered(loop, utf8('HELLO\r\n'), utf8('HELLO\r\n'))).toBe(true)
  })
  it('only looks for a copy that could mislead, so a short command hides nothing', () => {
    expect(answered(step({ input: '1' }), utf8('1\r\n'), utf8('OK 1\r\n'))).toBe(true)
  })
  it('compares bytes behind the copy that a half-duplex line returns', () => {
    const sent = fromHex(HEX.input)
    const read = step({ command: HEX, format: 'hex', mode: 'start', match: '01 03 ??' })
    expect(answered(read, sent, sent)).toBe(false)
    expect(answered(read, sent, sent, fromHex('01 03 02 00 07 F9 86'))).toBe(true)
    expect(answered(read, sent, fromHex('01 03 02 00 07 F9 86'))).toBe(true)
  })
})

describe('the settings file of a sequence', () => {
  it('comes back complete and names a broken entry', () => {
    const steps = [
      step({ input: 'AT+CWJAP="a","b"', wait: 20000 }),
      step({ on: false, command: HEX, format: 'hex', mode: 'start', match: '01 03 ??' }),
      step({ match: '' }),
    ]
    const back = readSteps(parseProfile('sequence', profileText('sequence', steps)))
    expect(back.map((s) => ({ ...s, id: 's' }))).toEqual(steps)
    expect(() => readSteps([steps[0], { command: { input: 'AT' }, wait: 1 }])).toThrow('第 2 条')
    expect(() => readSteps({})).toThrow('没有要依次发送的指令')
    expect(() => parseProfile('monitor', profileText('sequence', steps))).toThrow('对应')
  })
})
