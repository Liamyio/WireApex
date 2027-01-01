import { enoughTime, lateText } from '../../services/replyText'
import { tip } from '../tips'

interface Late {
  /** How long the device took. */
  ms: number
  /** The field that holds the timeout. */
  timeout: string
  set: (ms: string) => void
}
export function FixTimeout({ ms, timeout, set }: Late) {
  const enough = enoughTime(ms)
  if (Number(timeout) > ms || enough <= ms) return null
  return (
    <button type="button" className="btn small" {...tip('timeout.fix')} onClick={() => set(String(enough))}>
      改成 {enough} ms
    </button>
  )
}
export function LateHint({ ms, timeout, set }: Late) {
  return (
    <div className="late-hint">
      <p className="hint danger">
        {Number(timeout) > ms ? `超时已改成 ${timeout} ms，下一次读写时生效。` : lateText(ms)}
      </p>
      <FixTimeout ms={ms} timeout={timeout} set={set} />
    </div>
  )
}
