import { useState } from 'react'
import { Activity, Gauge, Pencil, Play, Plus, Square, Trash2 } from 'lucide-react'
import {
  FileButton,
  IconButton,
  Modal,
  saveFile,
  Select,
  session,
  timestamp,
  useLocal,
  useSession,
} from '../common'
import { tip, why } from '../tips'
import { exceptionText, type Order } from '../../protocols/modbusRtu'
import { uint } from '../../protocols/raw'
import { MAX_CHANNELS } from '../../workers/waves'
import {
  checkPoint,
  MAX_POINTS,
  pointName,
  pointSample,
  pointTypes,
  plotted,
  type Point,
  type PointType,
} from '../../services/monitor'
import {
  monitorDefaults,
  newId,
  parseProfile,
  profileText,
  readMonitor,
  type MonitorSettings,
} from '../../services/profiles'
import { connected } from '../../services/session'
import { errorMessage } from '../../services/store'
import type { Reply } from '../../services/scanner/slaves'
import { LateHint } from './LateHint'
import { ReadLogBar } from './ReadLogBar'

const typeNames: Record<PointType, string> = {
  uint16: 'uint16 · 无符号 16 位',
  int16: 'int16 · 有符号 16 位',
  hex: 'HEX · 原始值',
  uint32: 'uint32 · 无符号 32 位',
  int32: 'int32 · 有符号 32 位',
  float32: 'float32 · 小数',
  float64: 'float64 · 高精度小数',
}
const point = (v: Partial<Point>): Point => ({
  id: newId(),
  name: '',
  address: 0,
  type: 'uint16',
  order: 'ABCD',
  scale: 1,
  unit: '',
  ...v,
})
const example = (): MonitorSettings => ({
  ...monitorDefaults,
  fn: 4,
  points: [
    point({ name: '温度', address: 0, type: 'float32', unit: '℃' }),
    point({ name: '湿度', address: 2, type: 'float32', unit: '%' }),
    // Its large numbers would flatten the other two curves.
    point({ name: '计数', address: 4, plot: false }),
  ],
})
function reason({ result }: Reply, slow: boolean) {
  if (result.kind === 'exception') return exceptionText[result.code] ?? `异常 ${result.code}`
  if (result.kind === 'crc') return 'CRC 错误'
  return slow ? '回复太慢' : '无响应'
}

function Editor({
  value,
  adding,
  save,
  close,
}: {
  value: Point
  adding: boolean
  save: (points: Point[]) => void
  close: () => void
}) {
  const [edit, setEdit] = useState(value)
  const [address, setAddress] = useState(String(value.address))
  const [scale, setScale] = useState(String(value.scale))
  const [count, setCount] = useState('1')
  const [error, setError] = useState('')
  const wide = pointTypes[edit.type] > 1
  const text = (label: string, v: string, set: (v: string) => void, max = 32) => (
    <label className="field">
      {label}
      <input
        aria-label={label}
        maxLength={max}
        autoComplete="off"
        value={v}
        onChange={(e) => {
          setError('')
          set(e.target.value)
        }}
      />
    </label>
  )
  return (
    <Modal title={adding ? '添加数据' : `编辑 ${pointName(value)}`} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          try {
            const size = pointTypes[edit.type]
            const start = uint('地址', address, 0, 65535)
            const n = adding ? uint('连续个数', count, 1, MAX_POINTS) : 1
            const base = {
              ...edit,
              name: edit.name.trim(),
              unit: edit.unit.trim(),
              scale: Number(scale.trim() || NaN),
              // A single register has no register order, only a byte order.
              order: wide ? edit.order : edit.order === 'BADC' || edit.order === 'DCBA' ? 'BADC' : 'ABCD',
            } satisfies Point
            const points = Array.from({ length: n }, (_, i) => ({
              ...base,
              id: i ? newId() : base.id,
              name: n > 1 && base.name ? `${base.name} ${i + 1}` : base.name,
              address: start + i * size,
            }))
            points.forEach(checkPoint)
            save(points)
            close()
          } catch (err) {
            setError(errorMessage(err))
          }
        }}
      >
        <div className="form-row">
          {text('名称', edit.name, (name) => setEdit({ ...edit, name }), 28)}
          {text('寄存器地址', address, setAddress)}
        </div>
        <label className="field">
          数据类型
          <Select
            label="数据类型"
            tip="point.type"
            value={edit.type}
            options={Object.entries(typeNames)}
            onChange={(v) => setEdit({ ...edit, type: v as PointType })}
          />
        </label>
        <label className="field">
          字节序
          <Select
            label="字节序"
            tip="point.order"
            value={wide ? edit.order : edit.order === 'BADC' || edit.order === 'DCBA' ? 'BADC' : 'ABCD'}
            options={
              wide
                ? [
                    ['ABCD', 'ABCD · 常用'],
                    ['CDAB', 'CDAB · 寄存器对调'],
                    ['BADC', 'BADC · 字节对调'],
                    ['DCBA', 'DCBA · 全部反转'],
                  ]
                : [
                    ['ABCD', 'AB · 常用'],
                    ['BADC', 'BA · 字节对调'],
                  ]
            }
            onChange={(v) => setEdit({ ...edit, order: v as Order })}
          />
        </label>
        <div className="form-row">
          {edit.type !== 'hex' && text('倍率', scale, setScale)}
          {text('单位', edit.unit, (unit) => setEdit({ ...edit, unit }), 12)}
          {adding && text('连续个数', count, setCount)}
        </div>
        <p className="hint">显示值 = 读到的数 × 倍率。例如设备用 255 表示 25.5，倍率填 0.1。</p>
        {error && <p className="hint danger">{error}</p>}
        <div className="modal-buttons">
          <button type="submit" className="btn primary">
            保存数据
          </button>
        </div>
      </form>
    </Modal>
  )
}

/** `seeCurves` is there when the plot is on another page. */
export function Monitor({ seeCurves }: { seeCurves?: () => void }) {
  const s = useSession()
  const [stored, setConfig] = useLocal<MonitorSettings>('monitor', monitorDefaults)
  const config = Array.isArray(stored?.points)
    ? { ...monitorDefaults, ...stored, points: stored.points.filter((p) => p && p.type in pointTypes) }
    : monitorDefaults
  const [editing, setEditing] = useState<{ point: Point; adding: boolean } | null>(null)
  const { points } = config
  const running = s.job === 'watch'
  const locked = !!s.job
  const mock = s.config.kind === 'mock'
  const blocked = why(s, false)
  const patch = (v: Partial<MonitorSettings>) => setConfig({ ...config, ...v })
  const { watch } = s
  const drawn = new Set(plotted(points).map((c) => c.point.id))
  const draw = (id: string) =>
    patch({ points: points.map((p) => ({ ...p, plot: drawn.has(p.id) !== (p.id === id) })) })
  const slow = s.slow?.id === Number(config.station) ? s.slow : null
  const start = () => {
    if (running) return session.stop()
    try {
      void session.monitor({
        station: uint('从机 ID', config.station, 1, 247),
        interval: uint('读取间隔', config.interval, 100, 3600000),
        timeout: uint('超时', config.timeout, 20, 10000),
        fn: config.fn,
        points,
      })
    } catch (err) {
      session.notify(errorMessage(err), true)
    }
  }
  const field = (label: string, key: 'station' | 'interval' | 'timeout') => (
    <label className="field">
      {label}
      <input
        className="mono"
        aria-label={'监控' + label}
        inputMode="numeric"
        value={config[key]}
        disabled={locked}
        onChange={(e) => patch({ [key]: e.target.value })}
      />
    </label>
  )
  return (
    <>
      <section className="tool-section">
        <div className="mb-fields watch-fields">
          <label className="field">
            功能码
            <Select
              label="监控功能码"
              tip="watch.fn"
              why={blocked}
              value={config.fn}
              disabled={locked}
              options={[
                [3, '03 · 读保持寄存器'],
                [4, '04 · 读输入寄存器'],
              ]}
              onChange={(v) => patch({ fn: v === '4' ? 4 : 3 })}
            />
          </label>
          {field('从机 ID', 'station')}
          {field('间隔 (ms)', 'interval')}
          {field('超时 (ms)', 'timeout')}
        </div>
        <div className="row spread action-line">
          <div className="row">
            <button
              className="btn small"
              disabled={locked || points.length >= MAX_POINTS}
              {...tip('watch.add', blocked ?? `最多 ${MAX_POINTS} 项`)}
              onClick={() => {
                const last = points.at(-1)
                setEditing({
                  adding: true,
                  point: point(
                    last
                      ? {
                          address: Math.min(65535, last.address + pointTypes[last.type]),
                          type: last.type,
                          order: last.order,
                        }
                      : {},
                  ),
                })
              }}
            >
              <Plus size={15} />
              添加数据
            </button>
            <FileButton
              label="导入"
              tip="watch.import"
              why={blocked}
              disabled={locked}
              onText={(text) => {
                try {
                  setConfig(readMonitor(parseProfile('monitor', text)))
                  session.state.patch({ watch: null })
                  session.notify('已导入，并替换原来的监控配置')
                } catch (err) {
                  session.notify(errorMessage(err), true)
                }
              }}
            />
            <button
              className="subtle-link"
              disabled={!points.length}
              {...tip('watch.export', '还没有添加数据')}
              onClick={() => saveFile('数据监控.json', profileText('monitor', config))}
            >
              导出
            </button>
          </div>
          <button
            className={`btn ${running ? 'stop' : 'primary'}`}
            disabled={
              !running &&
              (!connected(s) || locked || !points.length || (mock && s.config.mock.mode !== 'modbus'))
            }
            {...tip(
              running ? 'watch.stop' : 'watch.start',
              why(s) ?? (points.length ? '先把设备模式改为「Modbus 虚拟从机」' : '先添加要看的数据'),
            )}
            onClick={start}
          >
            {running ? <Square size={15} /> : <Play size={15} />}
            {running ? '停止监控' : '开始监控'}
          </button>
        </div>
      </section>
      <section className="tool-section">
        {points.length ? (
          <>
            <div className="table-wrap">
              <table className="watch-table" aria-label="监控数据">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>数值</th>
                    <th>地址</th>
                    <th>更新时间</th>
                    <th>
                      <span className="sr-only">操作</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((p) => {
                    const found = watch
                      ? pointSample(p, watch.samples, { station: Number(config.station), fn: config.fn })
                      : undefined
                    const failure = found?.sample.failure
                    return (
                      <tr key={p.id}>
                        <td>{pointName(p)}</td>
                        <td className={failure ? 'is-old' : ''}>
                          <b>{found?.text ?? '—'}</b> {p.unit}
                        </td>
                        <td>{p.address}</td>
                        <td>
                          {failure ? (
                            <span className="danger">{reason(failure, !!slow)}</span>
                          ) : found?.sample.time ? (
                            timestamp(found.sample.time).slice(0, 8)
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          <div className="row icon-group">
                            <IconButton
                              label={`画曲线 ${pointName(p)}`}
                              tip="watch.plot"
                              why={
                                blocked ??
                                (p.type === 'hex'
                                  ? 'HEX 是原始值，不能画成曲线'
                                  : `最多画 ${MAX_CHANNELS} 条，请先关掉一条`)
                              }
                              aria-pressed={drawn.has(p.id)}
                              disabled={
                                locked || p.type === 'hex' || (!drawn.has(p.id) && drawn.size >= MAX_CHANNELS)
                              }
                              onClick={() => draw(p.id)}
                            >
                              <Activity size={14} />
                            </IconButton>
                            <IconButton
                              label={`编辑 ${pointName(p)}`}
                              tip="watch.edit"
                              why={blocked}
                              disabled={locked}
                              onClick={() => setEditing({ point: p, adding: false })}
                            >
                              <Pencil size={14} />
                            </IconButton>
                            <IconButton
                              label={`删除 ${pointName(p)}`}
                              tip="watch.delete"
                              why={blocked}
                              disabled={locked}
                              onClick={() => patch({ points: points.filter((x) => x !== p) })}
                            >
                              <Trash2 size={14} />
                            </IconButton>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="hint">
              {watch
                ? `已读取 ${watch.rounds} 轮，失败 ${watch.failures} 次。读取失败时保留上次的数值并变灰。`
                : '相邻的地址会合并读取。配置保存在本机。'}
            </p>
            {!!watch?.plots && seeCurves && (
              <button className="btn small" {...tip('watch.curves')} onClick={seeCurves}>
                <Activity size={15} />
                看曲线
              </button>
            )}
            {watch && slow && (
              <LateHint
                ms={slow.ms}
                timeout={config.timeout}
                set={(timeout) => {
                  patch({ timeout })
                  if (running) session.changeTimeout(Number(timeout))
                }}
              />
            )}
          </>
        ) : (
          <div className="waiting">
            <Gauge size={23} />
            添加要看的数据，软件会定时读取并换算成实际数值
            {mock && (
              <button
                className="btn small"
                disabled={locked}
                {...tip('watch.example', blocked)}
                onClick={() => setConfig(example())}
              >
                填入模拟设备示例
              </button>
            )}
          </div>
        )}
        <ReadLogBar />
      </section>
      {editing && (
        <Editor
          value={editing.point}
          adding={editing.adding}
          close={() => setEditing(null)}
          save={(next) => {
            if (!editing.adding)
              return patch({ points: points.map((p) => (p.id === next[0].id ? next[0] : p)) })
            if (points.length + next.length > MAX_POINTS) throw Error(`最多监控 ${MAX_POINTS} 项数据`)
            patch({ points: [...points, ...next] })
          }}
        />
      )}
    </>
  )
}
