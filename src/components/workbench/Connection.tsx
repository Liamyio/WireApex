import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  Cable,
  ChartNoAxesCombined,
  ChevronRight,
  Cpu,
  Database,
  FlaskConical,
  Plug,
  Power,
  RotateCcw,
  Search,
  Settings2,
  SquareTerminal,
  Unplug,
  Usb,
  Wifi,
  Zap,
} from 'lucide-react'
import {
  displayBytes,
  IconButton,
  Modal,
  Segmented,
  Select,
  session,
  useSession,
  useLocal,
  Switch,
  useStore,
} from '../common'
import { tip, why } from '../tips'
import { MascotWidget } from '../mascot/MascotWidget'
import type { Config, Kind, MockConfig } from '../../transports/types'
import { macRate, serialAvailable } from '../../transports/webSerial'
import { connected } from '../../services/session'
import { baudOptions, extraBauds } from '../../services/scanner/baud'
import { errorMessage } from '../../services/store'
import { uint } from '../../protocols/raw'

const rates = [...baudOptions, ...extraBauds].sort((a, b) => a - b)
const modes = [
  ['wave', '多通道波形'],
  ['modbus', 'Modbus 虚拟从机'],
  ['shell', '命令行设备'],
] as const
const types = [
  [
    'serial',
    <>
      <Usb size={18} />
      串口
    </>,
  ],
  [
    'ws',
    <>
      <Wifi size={18} />
      WebSocket
    </>,
  ],
  [
    'mock',
    <>
      <Cpu size={18} />
      Mock
    </>,
  ],
] as const

function Traffic() {
  const { started } = useSession()
  const [counters, setCounters] = useState({ tx: 0, rx: 0, txRate: 0, rxRate: 0 })
  useEffect(() => {
    let previous = { ...session.totals }
    let at = performance.now()
    setCounters({ ...previous, txRate: 0, rxRate: 0 })
    const timer = setInterval(() => {
      const now = performance.now()
      const { tx, rx } = session.totals
      const factor = 1000 / (now - at)
      setCounters({
        tx,
        rx,
        txRate: Math.round(Math.max(0, tx - previous.tx) * factor),
        rxRate: Math.round(Math.max(0, rx - previous.rx) * factor),
      })
      previous = { tx, rx }
      at = now
    }, 1000)
    return () => clearInterval(timer)
  }, [started])
  const reset = () => {
    session.totals.tx = session.totals.rx = 0
    setCounters({ tx: 0, rx: 0, txRate: 0, rxRate: 0 })
  }
  return (
    <section className="traffic">
      <div className="row spread">
        <h3>
          <ChartNoAxesCombined size={16} />
          流量统计
        </h3>
        <IconButton label="重置流量统计" tip="traffic.reset" onClick={reset}>
          <RotateCcw size={14} />
        </IconButton>
      </div>
      <div className="counter rx">
        <span>
          <ArrowDownLeft />
          RX
        </span>
        <b>{displayBytes(counters.rx)}</b>
        <small>{displayBytes(counters.rxRate)}/s</small>
      </div>
      <div className="counter tx">
        <span>
          <ArrowUpRight />
          TX
        </span>
        <b>{displayBytes(counters.tx)}</b>
        <small>{displayBytes(counters.txRate)}/s</small>
      </div>
    </section>
  )
}

function Options({ close }: { close: () => void }) {
  const { config, status } = useSession()
  const [edit, setEdit] = useState(config)
  const mock = edit.kind === 'mock'
  const locked = !mock && status !== 'offline'
  const updateMock = (v: Partial<MockConfig>) => setEdit({ ...edit, mock: { ...edit.mock, ...v } })
  const updateSerial = (v: Partial<Config['serial']>) =>
    setEdit({ ...edit, serial: { ...edit.serial, ...v } })
  return (
    <Modal title={mock ? '模拟设备参数' : '串口参数'} close={close}>
      {mock ? (
        <>
          <label className="field">
            设备实际波特率
            <Select
              label="设备实际波特率"
              value={edit.mock.deviceBaud}
              options={rates.map((n) => [n, String(n)])}
              onChange={(v) => updateMock({ deviceBaud: Number(v) })}
            />
          </label>
          <p className="hint">
            接收波特率与设备实际值不一致时，虚拟设备会产生乱码。可用波特率侦探找回正确值。
          </p>
          {edit.mock.mode === 'wave' ? (
            <div className="form-row">
              <label className="field">
                输出格式
                <Select
                  label="输出格式"
                  value={edit.mock.format}
                  onChange={(v) => updateMock({ format: v as MockConfig['format'] })}
                  options={[
                    ['kv', '键值对'],
                    ['csv', 'CSV / FireWater'],
                  ]}
                />
              </label>
              <label className="field">
                采样频率
                <Select
                  label="采样频率"
                  value={edit.mock.hz}
                  onChange={(v) => updateMock({ hz: Number(v) })}
                  options={[5, 10, 25, 50, 100, 200].map((n) => [n, n + ' Hz'])}
                />
              </label>
            </div>
          ) : edit.mock.mode === 'shell' ? (
            <p className="hint">
              在终端切换到「命令行」，点「开始输入」后可以打字。支持 Tab 补全、方向键和 Ctrl+C。
            </p>
          ) : (
            <p className="hint">
              从机 1 可读写地址 0–63，从机 7 可读写 100–115。其他从机不响应。重新连接会重置寄存器。
            </p>
          )}
        </>
      ) : (
        <>
          {locked && <p className="hint">请断开串口后修改数据格式。</p>}
          <div className="form-row">
            <label className="field">
              数据位
              <Select
                label="数据位"
                disabled={locked}
                value={edit.serial.dataBits}
                onChange={(v) => updateSerial({ dataBits: Number(v) as 7 | 8 })}
                options={[
                  [7, '7 bit'],
                  [8, '8 bit'],
                ]}
              />
            </label>
            <label className="field">
              停止位
              <Select
                label="停止位"
                disabled={locked}
                value={edit.serial.stopBits}
                onChange={(v) => updateSerial({ stopBits: Number(v) as 1 | 2 })}
                options={[
                  [1, '1 bit'],
                  [2, '2 bit'],
                ]}
              />
            </label>
          </div>
          <div className="form-row">
            <label className="field">
              校验位
              <Select
                label="校验位"
                disabled={locked}
                value={edit.serial.parity}
                onChange={(v) => updateSerial({ parity: v as ParityType })}
                options={[
                  ['none', '无'],
                  ['odd', '奇校验'],
                  ['even', '偶校验'],
                ]}
              />
            </label>
            <label className="field">
              流控
              <Select
                label="流控"
                disabled={locked}
                value={edit.serial.flowControl}
                onChange={(v) => updateSerial({ flowControl: v as FlowControlType })}
                options={[
                  ['none', '无'],
                  ['hardware', '硬件流控'],
                ]}
              />
            </label>
          </div>
        </>
      )}
      <div className="modal-buttons">
        <button className="btn" onClick={close}>
          {locked ? '关闭' : '取消'}
        </button>
        {!locked && (
          <button
            className="btn primary"
            onClick={() => {
              session.configure(edit)
              close()
            }}
          >
            应用参数
          </button>
        )}
      </div>
    </Modal>
  )
}

function Lines({ hardware }: { hardware: boolean }) {
  const s = useSession()
  const { signals, job } = s
  const locked = !!job && job !== 'console'
  const blocked = locked ? why(s) : undefined
  const taken = blocked ?? '硬件流控正在使用 RTS'
  const { dtr, rts } = signals ?? { dtr: true, rts: true }
  return (
    <div className="lines">
      <div className="row spread">
        <Switch
          label="DTR"
          checked={dtr}
          disabled={locked}
          tip="dtr"
          why={blocked}
          onChange={(v) => void session.setSignals({ dtr: v })}
        />
        <Switch
          label="RTS"
          checked={rts}
          disabled={locked || hardware}
          tip="rts"
          why={taken}
          onChange={(v) => void session.setSignals({ rts: v })}
        />
        <button
          className="btn small"
          disabled={locked || hardware}
          {...tip('reset.esp', taken)}
          onClick={() => void session.resetBoard()}
        >
          <RotateCcw size={13} />
          复位 ESP
        </button>
      </div>
      <p className="hint">
        {hardware ? '硬件流控正在使用 RTS，不能手动切换。' : '切换 DTR 或 RTS 可能让板子重启。'}
      </p>
    </div>
  )
}

export function Connection({ find }: { find: () => void }) {
  const s = useSession()
  const ports = useStore(session.ports.state)
  const { config, status, job } = s
  const { kind, mock, serial } = config
  const online = connected(s)
  const waiting = status === 'waiting'
  const [reconnect, setReconnect] = useLocal('reconnect', true)
  useEffect(() => {
    session.autoReconnect = reconnect
  }, [reconnect])
  const [remind, setRemind] = useLocal('remind', true)
  useEffect(() => {
    session.remind = remind
  }, [remind])
  const busy = !!job || status === 'opening' || status === 'closing'
  const blocked = why(s, false)
  const noSerial = kind === 'serial' && !serialAvailable()
  const [options, setOptions] = useState(false)
  const [custom, setCustom] = useState('')
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const rate = serial.baudRate
  const setRate = (v: string) => {
    if (v === 'custom') {
      setCustom(String(rate))
      setError('')
      setEditing(true)
    } else void session.changeRate(Number(v))
  }
  const mismatch = kind === 'mock' && mock.deviceBaud !== rate
  const port = kind === 'serial' ? session.ports.get(ports.selected) : undefined
  const real = port && macRate(port.getInfo(), rate)
  const serialParams = `${serial.dataBits}${serial.parity[0].toUpperCase()}${serial.stopBits}`
  return (
    <aside className="connection panel">
      <div className="connect-main">
        <div className="row spread">
          <h2>
            <Cable />
            连接配置
          </h2>
          {kind !== 'ws' && (
            <IconButton
              label={kind === 'mock' ? '模拟设备参数' : '串口参数'}
              tip={kind === 'mock' ? 'options.mock' : 'options.serial'}
              why={blocked}
              disabled={busy}
              onClick={() => setOptions(true)}
            >
              <Settings2 size={17} />
            </IconButton>
          )}
        </div>
        <Segmented<Kind>
          label="传输方式"
          className="transports"
          options={types}
          value={kind}
          disabled={busy}
          tips={{ serial: 'kind.serial', ws: 'kind.ws', mock: 'kind.mock' }}
          why={blocked}
          onChange={(value) => void session.switchKind(value)}
        />
        {kind === 'mock' && (
          <label className="field">
            设备模式
            <Select
              label="设备模式"
              icon={
                mock.mode === 'wave' ? (
                  <Activity size={16} />
                ) : mock.mode === 'shell' ? (
                  <SquareTerminal size={16} />
                ) : (
                  <Database size={16} />
                )
              }
              options={modes}
              tip="mode"
              why={blocked}
              disabled={busy}
              value={mock.mode}
              onChange={(v) =>
                session.configure({ ...config, mock: { ...mock, mode: v as MockConfig['mode'] } })
              }
            />
            <span className="hint">练习用的模拟数据，不是真实设备。</span>
          </label>
        )}
        {kind === 'serial' && !noSerial && (
          <div className="field">
            串口设备
            {online || waiting || !ports.items.length ? (
              <div className="port-label">
                <Usb size={16} />
                {online || waiting ? s.label : '连接时选择设备'}
              </div>
            ) : (
              <Select
                label="串口设备"
                icon={<Usb size={16} />}
                value={ports.selected ?? ''}
                disabled={busy}
                tip="port"
                why={blocked}
                options={[...ports.items.map((p) => [p.id, p.name] as const), ['add', '添加其他串口…']]}
                onChange={(v) => {
                  if (v !== 'add') return session.ports.select(Number(v))
                  session.ports.request().catch((err) => session.notify(errorMessage(err), true))
                }}
              />
            )}
          </div>
        )}
        {noSerial && (
          <div className="info-box">
            {window.isSecureContext ? '此浏览器不支持 Web Serial。' : '串口需要本机地址或 HTTPS。'}
            请在桌面 Chrome 或 Edge 中使用串口，或切换连接方式。
            <div className="row">
              <button className="btn small" {...tip('kind.ws')} onClick={() => void session.switchKind('ws')}>
                WebSocket
              </button>
              <button
                className="btn small"
                {...tip('kind.mock')}
                onClick={() => void session.switchKind('mock')}
              >
                Mock
              </button>
            </div>
          </div>
        )}
        {kind === 'ws' ? (
          <>
            <label className="field">
              WebSocket 地址
              <input
                type="url"
                className="mono"
                disabled={busy || online || waiting}
                autoComplete="off"
                spellCheck={false}
                placeholder="ws://192.168.1.10:8080"
                value={config.url}
                onChange={(e) => session.configure({ ...config, url: e.target.value })}
              />
            </label>
            <p className="hint">UTF-8 发送文本帧，HEX 和 RTU 发送二进制帧。HTTPS 页面建议使用 WSS。</p>
          </>
        ) : (
          !noSerial && (
            <>
              <label className="field">
                <span className="row spread">
                  波特率<span className="unit">bps</span>
                </span>
                <Select
                  label="波特率"
                  className="mono"
                  value={rate}
                  disabled={busy || waiting}
                  tip="baud"
                  why={why(s)}
                  icon={<Zap size={16} />}
                  options={[
                    ...Array.from(new Set([...rates, rate]))
                      .sort((a, b) => a - b)
                      .map((n) => [n, String(n)] as const),
                    ['custom', '自定义…'],
                  ]}
                  onChange={setRate}
                />
              </label>
              {kind === 'serial' && (
                <button
                  className="param-link"
                  disabled={busy}
                  {...tip('options.serial', blocked)}
                  onClick={() => setOptions(true)}
                >
                  <span>
                    {serialParams} · {serial.flowControl === 'none' ? '无流控' : '硬件流控'}
                  </span>
                  <ChevronRight size={15} />
                </button>
              )}
              {mismatch && !s.testing && <p className="hint danger">接收波特率与模拟设备不匹配</p>}
              {real && (
                <p className="hint danger">
                  Mac 自带的 CH340 驱动设不准 {rate}，实际约 {real}，收发很可能出错。请把设备和这里都改成
                  {rate === 921600 ? ' 460800 或 1000000' : '其他波特率'}，也可以试试沁恒官方驱动。
                </p>
              )}
            </>
          )
        )}
        {!noSerial && (
          <button
            className={`btn connect-btn ${online || waiting ? 'disconnect' : 'primary'}`}
            disabled={status === 'closing' || (status === 'opening' && kind !== 'ws')}
            {...tip(
              online
                ? 'disconnect'
                : waiting
                  ? 'reconnect.stop'
                  : status === 'opening'
                    ? 'connect.cancel'
                    : 'connect',
              blocked,
            )}
            onClick={() =>
              void (online || waiting || status === 'opening' ? session.disconnect() : session.connect())
            }
          >
            {online ? <Unplug size={17} /> : status === 'opening' ? <Power size={17} /> : <Plug size={17} />}
            {online
              ? '断开连接'
              : waiting
                ? '停止重连'
                : status === 'opening'
                  ? kind === 'ws'
                    ? '取消连接'
                    : '连接中…'
                  : status === 'closing'
                    ? '正在断开…'
                    : '连接设备'}
          </button>
        )}
        {waiting && (
          <>
            <p className="hint">
              {kind === 'serial'
                ? '正在等设备插回来。有些转接器没有编号，拔掉后浏览器认不出它，插好后请重新选择。'
                : '正在重新连接设备。'}
            </p>
            {kind === 'serial' && (
              <button className="btn" {...tip('reconnect.pick')} onClick={() => void session.pickPort()}>
                <Usb size={15} />
                重新选择串口
              </button>
            )}
          </>
        )}
        {kind !== 'mock' && !noSerial && (
          <>
            <Switch label="断线自动重连" tip="reconnect" checked={reconnect} onChange={setReconnect} />
            <Switch label="没导出时提醒" tip="remind" checked={remind} onChange={setRemind} />
          </>
        )}
        {online && (kind === 'serial' || (kind === 'mock' && mock.mode === 'shell')) && (
          <Lines hardware={kind === 'serial' && serial.flowControl === 'hardware'} />
        )}
        {((kind === 'serial' && !noSerial) || (kind === 'mock' && mock.mode === 'modbus')) && (
          <button className="btn" disabled={busy} {...tip('find.open', blocked)} onClick={find}>
            <Search size={15} />
            自动找端口
          </button>
        )}
        {online && kind === 'mock' && mock.mode === 'modbus' && (
          <button
            className="btn fault"
            disabled={busy || mismatch}
            {...tip('fault', blocked ?? '波特率和模拟设备不一致')}
            onClick={() =>
              void session.query({ id: 1, fn: 3, address: 0, count: 2, values: [] }, 300, { inject: true })
            }
          >
            <FlaskConical size={15} />
            注入 CRC 错误
          </button>
        )}
      </div>
      <Traffic />
      <MascotWidget />
      {options && <Options close={() => setOptions(false)} />}
      {editing && (
        <Modal title="自定义波特率" close={() => setEditing(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              try {
                const next = uint('波特率', custom, 1, 12000000)
                setEditing(false)
                void session.changeRate(next)
              } catch (err) {
                setError((err as Error).message)
              }
            }}
          >
            <label className="field">
              波特率 (bps)
              <input inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value)} />
            </label>
            {error && <p className="hint danger">{error}</p>}
            <div className="modal-buttons">
              <button type="submit" className="btn primary">
                应用
              </button>
            </div>
          </form>
        </Modal>
      )}
    </aside>
  )
}
