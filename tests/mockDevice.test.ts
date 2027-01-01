import { expect, it, vi } from 'vitest'
import { MockDevice } from '../src/transports/mockDevice'
import { defaults } from '../src/transports/types'

it('answers a command only after the command has gone out', async () => {
  vi.useFakeTimers()
  try {
    let out = ''
    const receive = (data: Uint8Array) => (out += new TextDecoder().decode(data))
    const device = new MockDevice(
      { ...defaults.mock, mode: 'shell' },
      115200,
      { receive, lost: vi.fn() },
      vi.fn(),
    )
    await device.connect()
    out = ''
    const send = (text: string) => device.write({ data: new TextEncoder().encode(text), format: 'text' })
    await send('ec')
    await send('ho hi\n')
    // The log records the command at this point. An earlier answer would stand above it.
    expect(out).toBe('')
    vi.advanceTimersByTime(50)
    expect(out).toContain('echo hi\r\nhi\r\n')
    await send('echo late\n')
    await device.disconnect()
    vi.advanceTimersByTime(50)
    expect(out).not.toContain('late')
  } finally {
    vi.useRealTimers()
  }
})
