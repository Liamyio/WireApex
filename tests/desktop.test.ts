import { createRequire } from 'node:module'
import { expect, test } from 'vitest'

const { portKey, describePorts } = createRequire(import.meta.url)('../desktop/src/ports.cjs')
const ch340 = { portId: 'a', portName: 'cu.usbserial-2130', vendorId: '6790', productId: '29987' }

test('a port picked before is recognised after a restart, another adapter of the same model is not', () => {
  expect(portKey({ ...ch340, portId: 'new' })).toBe(portKey(ch340))
  expect(portKey({ ...ch340, portName: 'cu.usbserial-2120' })).not.toBe(portKey(ch340))
  const s3 = { ...ch340, serialNumber: '30:30:F9' }
  expect(portKey({ ...s3, portName: 'COM9' })).toBe(portKey(s3))
})

test('the chooser shows USB ports first, with chip and system name', () => {
  const list = describePorts([
    { portId: 'x', portName: 'cu.debug-console' },
    { portId: 'c10', portName: 'COM10', vendorId: '4292', productId: '60000' },
    { ...ch340, portName: 'COM9' },
  ])
  expect(list.map((p: { path: string }) => p.path)).toEqual(['COM9', 'COM10', 'cu.debug-console'])
  expect(list[0].name).toBe('CH34x 1A86:7523')
  expect(list[1].name).toBe('CP210x 10C4:EA60')
})
