import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Check, Pencil } from 'lucide-react'
import { IconButton, Modal, useLocal } from '../common'
import { tip } from '../tips'
import type { Kind } from '../../transports/types'
import type { Trace } from '../../workers/waves'
import { palette, periodText, readings } from './plot'

export type Reading = Omit<Trace, 'points'>
export interface ChannelLabel {
  name: string
  unit: string
}
type Labels = Record<string, ChannelLabel>

// Device fields can have any name, including those of built-in object properties.
const lookup = (names: Labels, channel: string): ChannelLabel => {
  const saved = Object.prototype.hasOwnProperty.call(names, channel) ? names[channel] : undefined
  return { name: String(saved?.name || ''), unit: String(saved?.unit || '') }
}
const title = (names: Labels, channel: string) => lookup(names, channel).name || channel

/** Names and units per connection type. Device addresses are deliberately not used as keys. */
export function useChannelLabels(kind: Kind) {
  const [all, setAll] = useLocal<Partial<Record<Kind, Labels>>>('channels', {})
  const names = all?.[kind] ?? {}
  const rename = (channel: string, label: ChannelLabel) => {
    const next = Object.entries(names).filter(([key]) => key !== channel)
    if (label.name || label.unit) next.push([channel, label])
    setAll({ ...all, [kind]: Object.fromEntries(next) })
  }
  return [names, rename] as const
}

export function Readouts({
  data,
  names,
  hidden,
  toggle,
  edit,
}: {
  data: Reading[]
  names: Labels
  hidden: Set<string>
  toggle: (channel: string) => void
  edit: (channel: string) => void
}) {
  return (
    <div className="legend">
      <table aria-label="通道读数">
        <thead>
          <tr>
            <th>通道</th>
            <th {...tip('read.now')}>当前</th>
            <th {...tip('read.min')}>最小</th>
            <th {...tip('read.max')}>最大</th>
            <th {...tip('read.period')}>周期</th>
            <th>
              <span className="sr-only">设置</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {data.map(({ name, slot, unit: own, value, min, max, period }) => {
            const shown = title(names, name)
            const unit = lookup(names, name).unit || own
            const [now, low, high] = readings([value, min, max])
            return (
              <tr
                key={name}
                className={hidden.has(name) ? 'is-hidden' : ''}
                style={{ '--ch': palette[slot % palette.length] } as CSSProperties}
              >
                <td>
                  <button
                    className="channel"
                    aria-label={shown}
                    aria-pressed={!hidden.has(name)}
                    {...tip('channel', undefined, shown === name ? name : `${shown}（${name}）`)}
                    onClick={() => toggle(name)}
                  >
                    <i />
                    <span>{shown}</span>
                    {unit && <small>{unit}</small>}
                  </button>
                </td>
                <td>
                  <b>{now}</b>
                </td>
                <td>{low}</td>
                <td>{high}</td>
                <td>{periodText(period)}</td>
                <td>
                  <IconButton label={`设置 ${shown}`} tip="channel.edit" onClick={() => edit(name)}>
                    <Pencil />
                  </IconButton>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function ChannelEditor({
  channel,
  names,
  others,
  save,
  close,
}: {
  channel: string
  names: Labels
  others: string[]
  save: (label: ChannelLabel) => void
  close: () => void
}) {
  const saved = lookup(names, channel)
  const [name, setName] = useState(saved.name)
  const [unit, setUnit] = useState(saved.unit)
  const [error, setError] = useState('')
  const field = useRef<HTMLInputElement>(null)
  // The dialog opens with its close button focused.
  useEffect(() => field.current?.focus(), [])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    const shown = clean || channel
    if (others.some((other) => title(names, other) === shown)) return setError('已有同名通道，请换一个名称')
    save({ name: clean === channel ? '' : clean, unit: unit.trim() })
    close()
  }
  return (
    <Modal title={`设置通道 ${channel}`} close={close}>
      <form onSubmit={submit}>
        <label className="field">
          显示名称
          <input
            aria-label="显示名称"
            ref={field}
            maxLength={32}
            placeholder={channel}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setError('')
            }}
          />
        </label>
        <label className="field">
          单位
          <input
            aria-label="单位"
            maxLength={12}
            placeholder="例如 °C、V、rpm，可留空"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
          />
        </label>
        <p>只改变显示，不换算数值。留空名称可恢复设备的原名。设置保存在这台设备的浏览器里。</p>
        {error && (
          <p className="hint danger" role="alert">
            {error}
          </p>
        )}
        <div className="modal-buttons">
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button className="btn primary">
            <Check size={16} />
            保存
          </button>
        </div>
      </form>
    </Modal>
  )
}
