// What the shell knows about a serial port. Unlike a web page it also sees the COM or tty name.
const vendors = {
  '1a86': 'CH34x',
  '10c4': 'CP210x',
  '0403': 'FTDI',
  '067b': 'PL2303',
  '0483': 'STM32',
  2341: 'Arduino',
  '303a': 'ESP32',
}
// Electron gives the ids as decimal text.
const hex = (value) =>
  value === undefined || value === '' ? '' : Number(value).toString(16).toUpperCase().padStart(4, '0')

/** Tells the same adapter in the same place apart from others. The id Electron gives a port changes
 * with every start. An adapter with a serial number is recognised in any socket. */
function portKey(port) {
  const { vendorId, productId, serialNumber, portName } = port
  return JSON.stringify([hex(vendorId), hex(productId), serialNumber || portName || ''])
}
function describePorts(ports) {
  return ports
    .map((port) => {
      const vendor = hex(port.vendorId)
      const chip = vendor && (vendors[vendor.toLowerCase()] ?? 'USB')
      return {
        id: port.portId,
        usb: !!vendor,
        path: port.portName || '串口',
        name: vendor ? `${chip} ${vendor}:${hex(port.productId)}` : port.displayName || '系统串口',
      }
    })
    .sort((a, b) => Number(b.usb) - Number(a.usb) || a.path.localeCompare(b.path, 'en', { numeric: true }))
}
module.exports = { portKey, describePorts }
