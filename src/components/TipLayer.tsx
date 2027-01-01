import { useEffect, useLayoutEffect, useRef, useState } from 'react'

const SELECTOR = '[data-tip], [data-tip-name]'
const HOVER = 350
const HOLD = 500
const RELEASE = 300
const GAP = 8
const EDGE = 8

const read = (node: HTMLElement) => {
  const { tip, tipName, why } = node.dataset
  const off = node.matches(':disabled') || !!node.querySelector(':disabled')
  return { name: tipName, text: tip, why: off ? why : undefined }
}
type Shown = { node: HTMLElement } & ReturnType<typeof read>

/** One layer explains every control marked with `tip()`. It appears on hover, on keyboard focus and
 * on a long press. It never takes a click and never delays one. */
export function TipLayer() {
  const [shown, setShown] = useState<Shown | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let node: HTMLElement | null = null
    let described: Element | null = null
    let timer = 0
    let tabbing = false
    let held = false
    let origin = { x: 0, y: 0 }
    const hide = () => {
      clearTimeout(timer)
      described?.removeAttribute('aria-describedby')
      described = null
      setShown(null)
    }
    const find = (el: Element | null) => el?.closest<HTMLElement>(SELECTOR) ?? null
    const show = (target: HTMLElement) => {
      if (target.isConnected) setShown({ node: target, ...read(target) })
    }
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10) clearTimeout(timer)
        return
      }
      // Disabled controls are not reliable event targets, so look at what is under the pointer.
      const next = find(document.elementFromPoint(e.clientX, e.clientY))
      if (next === node) return
      node = next
      hide()
      if (next) timer = window.setTimeout(() => show(next), HOVER)
    }
    const down = (e: PointerEvent) => {
      tabbing = held = false
      hide()
      if (e.pointerType !== 'touch') return
      node = null
      origin = { x: e.clientX, y: e.clientY }
      const target = find(document.elementFromPoint(e.clientX, e.clientY))
      // Stopping must work no matter how long the finger stays down.
      if (!target || target.matches('.stop, .stop-all, .disconnect')) return
      timer = window.setTimeout(() => {
        held = true
        show(target)
      }, HOLD)
    }
    const up = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return
      if (!held) return clearTimeout(timer)
      // Phones may leave out the click after a long press. The next one must not be lost.
      timer = window.setTimeout(() => (held = false), RELEASE)
    }
    const click = (e: MouseEvent) => {
      if (!held) return
      held = false
      e.preventDefault()
      e.stopPropagation()
    }
    const menu = (e: Event) => {
      if (held) e.preventDefault()
    }
    const key = (e: KeyboardEvent) => {
      tabbing = e.key === 'Tab'
      hide()
    }
    const focus = (e: FocusEvent) => {
      if (!tabbing) return
      const target = find(e.target as Element)
      if (!target) return
      hide()
      if (target.dataset.tip) {
        described = e.target as Element
        described.setAttribute('aria-describedby', 'tip')
      }
      // The text must be there before a screen reader looks it up.
      show(target)
    }
    const scroll = (e: Event) => {
      setShown((old) => {
        if (old && (e.target as Node).contains(old.node)) return null
        return old
      })
    }
    const leave = () => {
      node = null
      hide()
    }
    const out = (e: PointerEvent) => {
      // Lifting a finger also leaves the page, but the text has to stay readable.
      if (e.pointerType !== 'touch') leave()
    }
    const blur = () => {
      if (!held) hide()
    }
    const root = document.documentElement
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    document.addEventListener('click', click, true)
    document.addEventListener('contextmenu', menu, true)
    document.addEventListener('keydown', key, true)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', blur)
    document.addEventListener('scroll', scroll, true)
    root.addEventListener('pointerleave', out)
    window.addEventListener('blur', leave)
    return () => {
      hide()
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', up, true)
      document.removeEventListener('click', click, true)
      document.removeEventListener('contextmenu', menu, true)
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', blur)
      document.removeEventListener('scroll', scroll, true)
      root.removeEventListener('pointerleave', out)
      window.removeEventListener('blur', leave)
    }
  }, [])

  // The control may change or go away while its tip is open.
  const node = shown?.node
  useEffect(() => {
    if (!node) return
    const timer = setInterval(() => {
      setShown((old) => {
        if (old?.node !== node) return old
        if (!node.isConnected || !node.getClientRects().length) return null
        const now = read(node)
        return now.text === old.text && now.why === old.why && now.name === old.name ? old : { node, ...now }
      })
    }, 300)
    return () => clearInterval(timer)
  }, [node])

  useLayoutEffect(() => {
    const el = box.current
    if (!el || !shown) return
    // The top layer keeps it above dialogs. Older browsers fall back to z-index.
    if (el.showPopover && !el.matches(':popover-open')) el.showPopover()
    const at = shown.node.getBoundingClientRect()
    const { offsetWidth: w, offsetHeight: h } = el
    const below = at.bottom + GAP
    const top = below + h > innerHeight - EDGE && at.top - GAP - h >= EDGE ? at.top - GAP - h : below
    const left = Math.max(EDGE, Math.min(innerWidth - EDGE - w, at.left + at.width / 2 - w / 2))
    el.style.top = Math.max(EDGE, Math.min(innerHeight - EDGE - h, top)) + 'px'
    el.style.left = left + 'px'
    el.style.visibility = 'visible'
  }, [shown])

  if (!shown) return null
  return (
    <div className="tip" id="tip" role="tooltip" popover="manual" ref={box}>
      {shown.name && <b>{shown.name}</b>}
      {shown.text && <span>{shown.text}</span>}
      {shown.why && <span className="tip-why">现在不能点：{shown.why}。</span>}
    </div>
  )
}
