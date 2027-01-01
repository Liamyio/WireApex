import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'
import { ChevronDown, X } from 'lucide-react'
import { BRAND } from '../brand'
import { Session } from '../services/session'
import type { Store } from '../services/store'
import { tip, type Tip } from './tips'

export const session = new Session()
const skip = () => () => {}
export function useStore<T>(store: Store<T>, active = true) {
  return useSyncExternalStore(active ? store.subscribe : skip, store.read)
}
export const useSession = () => useStore(session.state)

/** The prefix comes from the former name of the app. A new one would lose what people have stored. */
const STORED = 'bwl.'
export function useLocal<T>(key: string, fallback: T) {
  const [value, set] = useState<T>(() => {
    try {
      const s = localStorage.getItem(STORED + key)
      return s === null ? fallback : (JSON.parse(s) as T)
    } catch {
      return fallback
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(STORED + key, JSON.stringify(value))
    } catch {
      /* private browsing */
    }
  }, [key, value])
  return [value, set] as const
}
export function useMedia(query: string) {
  const [matches, set] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const mq = matchMedia(query)
    const change = () => set(mq.matches)
    change()
    mq.addEventListener('change', change)
    return () => mq.removeEventListener('change', change)
  }, [query])
  return matches
}
/** What the tip layer says about a control, and why it is disabled. */
type Explained = { tip?: Tip; why?: string }
export function IconButton({
  label,
  className,
  children,
  tip: key,
  why,
  ...props
}: { label: string } & Explained & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      {...tip(key, why, label)}
      className={`icon-btn ${className || ''}`}
      {...props}
    >
      {children}
    </button>
  )
}

export function Select({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  icon,
  tip: key,
  why,
}: Explained & {
  label: string
  value: string | number
  options: readonly (readonly [string | number, string])[]
  onChange: (s: string) => void
  disabled?: boolean
  className?: string
  icon?: ReactNode
}) {
  return (
    <div className={`select-wrap ${className || ''} ${icon ? 'select-icon' : ''}`} {...tip(key, why)}>
      {icon}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {options.map(([v, title]) => (
          <option key={v} value={v}>
            {title}
          </option>
        ))}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </div>
  )
}
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  tips,
  why,
}: {
  label: string
  value: T
  options: readonly (readonly [T, ReactNode, string?])[]
  onChange: (v: T) => void
  disabled?: boolean
  className?: string
  tips?: Record<T, Tip>
  why?: string
}) {
  return (
    <div className={`segmented ${className || ''}`} role="group" aria-label={label}>
      {options.map(([v, content, name]) => (
        <button
          type="button"
          key={v}
          disabled={disabled}
          aria-label={name}
          aria-pressed={v === value}
          {...tip(tips?.[v], why)}
          onClick={() => onChange(v)}
        >
          {content}
        </button>
      ))}
    </div>
  )
}

export function Modal({
  title,
  children,
  close,
  className,
}: {
  title: string
  children: ReactNode
  close: () => void
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      className={className}
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modal-inner">
        <header>
          <h2>{title}</h2>
          <IconButton label="关闭" onClick={close}>
            <X size={19} />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  )
}

export function Switch({
  checked,
  label,
  onChange,
  disabled,
  tip: key,
  why,
}: Explained & {
  checked: boolean
  label: string
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      role="switch"
      aria-label={label}
      aria-checked={checked}
      type="button"
      className="toggle"
      disabled={disabled}
      {...tip(key, why)}
      onClick={() => onChange(!checked)}
    >
      <span className="track">
        <span />
      </span>
      <span>{label}</span>
    </button>
  )
}

export function displayBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1048576).toFixed(2)} MB`
}
export function timestamp(ms: number) {
  const d = new Date(ms)
  return (
    [d.getHours(), d.getMinutes(), d.getSeconds()].map((t) => String(t).padStart(2, '0')).join(':') +
    '.' +
    String(d.getMilliseconds()).padStart(3, '0')
  )
}
export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((t) => String(t).padStart(2, '0'))
    .join(':')
}

/** Every downloaded file starts with the name of the app. */
export function saveFile(name: string, content: BlobPart | BlobPart[], type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content].flat(), { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${BRAND}-${name}`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function FileButton({
  label,
  disabled,
  onText,
  tip: key,
  why,
}: Explained & {
  label: string
  disabled?: boolean
  onText: (text: string) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <button
        type="button"
        className="subtle-link"
        disabled={disabled}
        {...tip(key, why)}
        onClick={() => ref.current?.click()}
      >
        {label}
      </button>
      <input
        ref={ref}
        hidden
        type="file"
        accept=".json,application/json"
        aria-label={label + '文件'}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void file.text().then(onText)
        }}
      />
    </>
  )
}
