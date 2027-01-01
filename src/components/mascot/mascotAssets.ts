import idle from './art/idle.svg'
import scanning from './art/scanning.svg'
import connected from './art/connected.svg'
import crcError from './art/crcError.svg'
import timeout from './art/timeout.svg'
import wavePause from './art/wavePause.svg'

// Bundled illustrations are static, including in reduced-motion mode.
const paintings = import.meta.glob<string>('./art/painted/*.webp', { eager: true, import: 'default' })
declare const __MASCOT_FILES__: string[]
export const mascotAssets = {
  idle: { src: idle, title: '待机', color: '#c7a792' },
  scanning: { src: scanning, title: '扫描中', color: '#6ea4c1' },
  connected: { src: connected, title: '已连接', color: '#77ba9f' },
  crcError: { src: crcError, title: 'CRC 异常 / 乱码', color: '#e26353' },
  timeout: { src: timeout, title: '响应超时', color: '#9d97ae' },
  wavePause: { src: wavePause, title: '波形暂停', color: '#e28f78' },
}
export type MascotState = keyof typeof mascotAssets

// The Vite index avoids repeated 404 requests when no optional art has been installed.
export function sources(state: MascotState, reducedMotion: boolean) {
  const exts = reducedMotion ? ['png'] : ['webp', 'png', 'gif']
  const overrides = exts.map((ext) => state + '.' + ext).filter((f) => __MASCOT_FILES__.includes(f))
  const artwork = paintings[`./art/painted/${state}.webp`]
  return [
    ...overrides.map((f) => `${import.meta.env.BASE_URL}mascot/${f}`),
    artwork,
    mascotAssets[state].src,
  ].filter(Boolean)
}
