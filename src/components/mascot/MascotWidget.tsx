import { useState, type CSSProperties } from 'react'
import { EyeOff, Cat } from 'lucide-react'
import { IconButton, useLocal, useMedia, useSession } from '../common'
import { mascotAssets, sources, type MascotState } from './mascotAssets'

function Avatar({ pose, reduce }: { pose: MascotState; reduce: boolean }) {
  const [index, setIndex] = useState(0)
  const options = sources(pose, reduce)
  return (
    <img
      src={options[index]}
      alt={mascotAssets[pose].title}
      draggable={false}
      onError={() => {
        if (index + 1 < options.length) setIndex(index + 1)
      }}
    />
  )
}

export function MascotWidget() {
  const s = useSession()
  const [hidden, setHidden] = useLocal('hideMascot', false)
  const reduce = useMedia('(prefers-reduced-motion: reduce)')
  const pose: MascotState =
    s.job === 'find' && !s.confirmation
      ? 'scanning'
      : s.status !== 'online'
        ? 'idle'
        : (s.job === 'baud' || s.job === 'ids') && !s.confirmation
          ? 'scanning'
          : s.config.kind === 'mock' &&
              s.config.mock.deviceBaud !== s.config.serial.baudRate &&
              s.config.mock.mode !== 'modbus'
            ? 'crcError'
            : (s.alert ?? (s.paused ? 'wavePause' : 'connected'))
  const asset = mascotAssets[pose]
  if (hidden)
    return (
      <div className="mascot-hidden">
        <IconButton label="显示看板娘" onClick={() => setHidden(false)}>
          <Cat size={18} />
        </IconButton>
      </div>
    )
  return (
    <div className="mascot" data-state={pose} style={{ '--aura': asset.color } as CSSProperties}>
      <div className="mascot-stage" title={asset.title}>
        <svg viewBox="0 0 280 200" className="constellation" fill="none" aria-hidden="true">
          <g stroke="#c78f56" strokeOpacity=".38" strokeWidth=".8">
            <ellipse cx="140" cy="115" rx="135" ry="37" transform="rotate(-15 140 115)" />
            <ellipse
              cx="140"
              cy="115"
              rx="120"
              ry="58"
              transform="rotate(20 140 115)"
              strokeDasharray="2.3 5"
            />
            <path d="M8 42 32 52 74 23 82 47M267 156l-26 18-39-18M196 19l24 10 19-17 20 21" />
          </g>
          <g fill="#ce914f">
            {[
              [8, 42],
              [32, 52],
              [74, 23],
              [82, 47],
              [267, 156],
              [241, 174],
              [202, 156],
              [196, 19],
              [220, 29],
              [239, 12],
              [259, 33],
              [28, 80],
              [49, 127],
              [227, 89],
              [40, 185],
              [10, 143],
              [183, 30],
            ].map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r={i % 3 ? 1.5 : 2.4} opacity={i % 2 ? 0.64 : 0.38} />
            ))}
          </g>
          <path
            d="M38 87q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9M242 51q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7"
            fill="#d2954d"
          />
        </svg>
        <div className="aura" />
        <Avatar key={pose + reduce} pose={pose} reduce={reduce} />
      </div>
      <IconButton label="隐藏看板娘" className="mascot-toggle" onClick={() => setHidden(true)}>
        <EyeOff size={15} />
      </IconButton>
    </div>
  )
}
