// The desktop shell. It shows the same page as the browser version and adds what a browser would
// otherwise bring along: the serial port chooser, permissions and the menu.
const { app, BrowserWindow, Menu, dialog, net, protocol, session, shell } = require('electron')
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { extname, join, resolve, sep } = require('node:path')
const { pathToFileURL } = require('node:url')
const { portKey, describePorts } = require('./ports.cjs')

const ORIGIN = 'app://wireapex'
const ROOT = join(__dirname, '..', 'web')
const NAME = 'WireApex · 极讯'
const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
const mac = process.platform === 'darwin'

// Only for the tests, so that they never touch the settings of the installed app.
if (process.env.WIREAPEX_USER_DATA) app.setPath('userData', resolve(process.env.WIREAPEX_USER_DATA))

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])

let main
let quitting = false
let chooser

function serve() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    const path = resolve(ROOT, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname))
    if (url.host !== 'wireapex' || !path.startsWith(ROOT + sep) || !extname(path) || !existsSync(path))
      return new Response(null, { status: 404 })
    const file = await net.fetch(pathToFileURL(path).href)
    const headers = new Headers(file.headers)
    headers.set('Content-Security-Policy', CSP)
    headers.set('X-Content-Type-Options', 'nosniff')
    return new Response(file.body, { status: file.status, headers })
  })
}

// Ports the user picked before. Without this list every start would ask again.
const grantsFile = () => join(app.getPath('userData'), 'ports.json')
let granted = new Set()
function loadGrants() {
  try {
    granted = new Set(JSON.parse(readFileSync(grantsFile(), 'utf8')))
  } catch {
    /* first start, or the file is damaged: ask again */
  }
}
function grant(port) {
  granted.add(portKey(port))
  try {
    writeFileSync(grantsFile(), JSON.stringify([...granted]))
  } catch {
    /* still valid until the app is closed */
  }
}

// Electron shows the page no ports at all, not even those the handler below allows, until one has been
// requested. That is so after a start and again once the last known port was unplugged. So whenever
// there is none, a request is made here and stays open until a port the user picked before turns up.
let quiet = false
let stopWaiting
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const REQUEST = `navigator.serial.requestPort().then(
  () => { navigator.serial.dispatchEvent(new Event('connect')) }, () => {})`
// Electron does not reliably tell the page that a port is gone, so look from time to time.
const COUNT = 'navigator.serial.getPorts().then((ports) => ports.length)'
async function keepPorts(page) {
  // Loading the page again ends the scripts, and with them this loop.
  let current = true
  page.once('did-start-loading', () => (current = false))
  try {
    while (current && !page.isDestroyed()) {
      if (granted.size && !chooser && !(await page.executeJavaScript(COUNT)) && current && !chooser) {
        quiet = true
        await page.executeJavaScript(REQUEST, true)
      }
      await pause(1000)
    }
  } catch {
    /* the page is gone */
  }
}
function waitForKnownPort(ses, ports, done) {
  quiet = false
  const finish = (id) => {
    ses.off('serial-port-added', added)
    stopWaiting = undefined
    done(id)
  }
  const added = (_, port) => granted.has(portKey(port)) && finish(port.portId)
  const known = ports.find((port) => granted.has(portKey(port)))
  if (known) return done(known.portId)
  ses.on('serial-port-added', added)
  stopWaiting = () => finish('')
}

function permissions(ses) {
  const own = (url) => typeof url === 'string' && (url === ORIGIN || url.startsWith(ORIGIN + '/'))
  const allowed = new Set([
    'serial',
    'fileSystem',
    'clipboard-sanitized-write',
    'clipboard-read',
    // Newer Chromium versions ask before a page may reach devices in the local network.
    'local-network-access',
    'local-network',
    'loopback-network',
  ])
  ses.setPermissionCheckHandler((_, permission, origin) => own(origin) && allowed.has(permission))
  ses.setPermissionRequestHandler((_, permission, done, details) =>
    done(own(details.requestingUrl) && allowed.has(permission)),
  )
  ses.setDevicePermissionHandler(
    ({ deviceType, origin, device }) =>
      deviceType === 'serial' && own(origin) && granted.has(portKey(device)),
  )
  ses.on('select-serial-port', (event, ports, _, done) => {
    event.preventDefault()
    if (quiet) return waitForKnownPort(ses, ports, done)
    stopWaiting?.()
    choosePort(ses, ports, done)
  })
}

function choosePort(ses, ports, done) {
  chooser?.destroy()
  const list = [...ports]
  const win = new BrowserWindow({
    parent: main,
    modal: true,
    width: 460,
    height: 420,
    resizable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    title: '选择串口',
    backgroundColor: '#fffdfa',
    webPreferences: { preload: join(__dirname, 'chooser-preload.cjs'), sandbox: true },
  })
  chooser = win
  win.removeMenu?.()
  const send = () => win.isDestroyed() || win.webContents.send('ports', describePorts(list))
  const added = (_, port) => {
    if (!list.some((p) => p.portId === port.portId)) list.push(port)
    send()
  }
  const removed = (_, port) => {
    const at = list.findIndex((p) => p.portId === port.portId)
    if (at >= 0) list.splice(at, 1)
    send()
  }
  let picked = ''
  ses.on('serial-port-added', added)
  ses.on('serial-port-removed', removed)
  win.webContents.ipc.on('ready', send)
  win.webContents.ipc.on('pick', (_, id) => {
    const port = list.find((p) => p.portId === id)
    if (port) {
      grant(port)
      picked = port.portId
    }
    win.destroy()
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.once('ready-to-show', () => win.show())
  win.once('closed', () => {
    ses.off('serial-port-added', added)
    ses.off('serial-port-removed', removed)
    if (chooser === win) chooser = undefined
    // An empty id tells the page that nothing was chosen.
    done(picked)
  })
  void win.loadFile(join(__dirname, 'chooser.html'))
}

function openWindow() {
  main = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 375,
    minHeight: 560,
    show: false,
    title: NAME,
    backgroundColor: '#f6f3ee',
    // A minimised window must keep receiving, answering and recording at full speed.
    webPreferences: { sandbox: true, backgroundThrottling: false, spellcheck: false },
  })
  const page = main.webContents
  main.once('ready-to-show', () => main.show())
  main.on('closed', () => (main = undefined))
  page.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  page.on('will-navigate', (event) => {
    if (!event.url.startsWith(ORIGIN + '/')) event.preventDefault()
  })
  page.on('did-finish-load', () => void keepPorts(page))
  // Without this, a page that asks before closing could not be closed at all.
  page.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(main, {
      type: 'question',
      buttons: ['留在这里', '仍然关闭'],
      defaultId: 0,
      cancelId: 0,
      message: '还有没保存的记录',
      detail: '终端或 Modbus 的记录还没导出，或者正在存文件。关闭后找不回来，需要的话请先导出或停止存文件。',
    })
    if (choice === 1) event.preventDefault()
    else quitting = false
  })
  page.on('render-process-gone', (_, { reason }) => {
    if (reason === 'clean-exit' || quitting || !main) return
    const choice = dialog.showMessageBoxSync(main, {
      type: 'error',
      buttons: ['重新载入', '退出'],
      message: '页面意外停止',
      detail: `没有导出的记录已经丢失。原因：${reason}`,
    })
    if (choice === 0) page.reload()
    else app.quit()
  })
  void main.loadURL(ORIGIN + '/')
}

function menu() {
  const edit = {
    label: '编辑',
    submenu: [
      { role: 'undo', label: '撤销' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { role: 'selectAll', label: '全选' },
    ],
  }
  const view = {
    label: '显示',
    submenu: [
      { role: 'zoomIn', label: '放大' },
      { role: 'zoomOut', label: '缩小' },
      { role: 'resetZoom', label: '实际大小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '全屏' },
      { role: 'toggleDevTools', label: '开发者工具' },
    ],
  }
  const own = {
    label: 'WireApex',
    submenu: [
      { role: 'about', label: '关于 WireApex' },
      { type: 'separator' },
      { role: 'hide', label: '隐藏 WireApex' },
      { role: 'hideOthers', label: '隐藏其他' },
      { role: 'unhide', label: '全部显示' },
      { type: 'separator' },
      { role: 'quit', label: '退出 WireApex' },
    ],
  }
  const windows = {
    label: '窗口',
    submenu: [
      { role: 'minimize', label: '最小化' },
      { role: 'close', label: '关闭窗口' },
    ],
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(mac ? [own, edit, view, windows] : [edit, view]))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!main) return
    if (main.isMinimized()) main.restore()
    main.focus()
  })
  app.on('before-quit', () => (quitting = true))
  app.on('window-all-closed', () => app.quit())
  void app.whenReady().then(() => {
    app.setAboutPanelOptions({ applicationName: NAME, copyright: '' })
    serve()
    loadGrants()
    permissions(session.defaultSession)
    menu()
    openWindow()
  })
}
