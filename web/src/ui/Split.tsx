// Two panes with a draggable divider. The first pane's share is remembered per `id` in localStorage.
// Drag the divider, use the arrow keys while it has focus, or double-click it to restore the default.
// On phone-sized screens the panes stack vertically instead, with the heights given by `stacked`.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { cn } from './primitives'
import { COMPACT, useMedia } from './useMedia'

const HANDLE = 8 // px

function load(id: string, fallback: number) {
  try {
    const v = Number(localStorage.getItem(`rvsim.split.${id}`))
    return v > 0 && v < 1 ? v : fallback
  } catch {
    return fallback
  }
}
function save(id: string, v: number) {
  try {
    localStorage.setItem(`rvsim.split.${id}`, String(v))
  } catch {
    /* not persisted */
  }
}

interface Props {
  id: string
  orientation?: 'horizontal' | 'vertical'   // horizontal: side by side; vertical: stacked
  initial: number                           // first pane's default share of the space (0..1)
  minFirst?: number                         // px
  minSecond?: number                        // px
  children: [ReactNode, ReactNode]
  className?: string
  stacked?: [string, string]                // CSS heights of the panes when stacked (default: their content)
}

export function Split({ id, orientation = 'horizontal', initial, minFirst = 120, minSecond = 120, children, className, stacked }: Props) {
  const compact = useMedia(COMPACT)
  const box = useRef<HTMLDivElement>(null)
  const [share, setShare] = useState(() => load(id, initial))
  const [total, setTotal] = useState(0)
  const [dragging, setDragging] = useState(false)
  const horizontal = orientation === 'horizontal'

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setTotal(horizontal ? el.clientWidth : el.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [horizontal, compact])
  useEffect(() => save(id, share), [id, share])

  const avail = Math.max(0, total - HANDLE)
  const clampPx = (px: number) => Math.max(Math.min(minFirst, avail), Math.min(px, avail - Math.min(minSecond, avail)))
  const firstPx = total ? clampPx(share * avail) : undefined
  const setPx = (px: number) => avail > 0 && setShare(Math.min(0.98, Math.max(0.02, clampPx(px) / avail)))

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = box.current!
    const rect = el.getBoundingClientRect()
    const start = horizontal ? rect.left : rect.top
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize'
    const move = (ev: globalThis.PointerEvent) => setPx((horizontal ? ev.clientX : ev.clientY) - start - HANDLE / 2)
    const up = () => {
      setDragging(false)
      document.body.style.cursor = ''
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16
    const back = horizontal ? 'ArrowLeft' : 'ArrowUp'
    const fwd = horizontal ? 'ArrowRight' : 'ArrowDown'
    if (e.key === back || e.key === fwd) {
      e.preventDefault()
      setPx((firstPx ?? 0) + (e.key === fwd ? step : -step))
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      setPx(e.key === 'Home' ? 0 : avail)
    }
  }

  if (compact)
    return (
      <div className={cn('flex w-full flex-col gap-2', className)}>
        <div className="min-w-0 shrink-0" style={{ height: stacked?.[0] ?? 'auto' }}>{children[0]}</div>
        <div className="min-w-0 shrink-0" style={{ height: stacked?.[1] ?? 'auto' }}>{children[1]}</div>
      </div>
    )

  return (
    <div ref={box} className={cn('flex h-full w-full min-h-0 min-w-0', horizontal ? 'flex-row' : 'flex-col', dragging && 'select-none', className)}>
      <div className="min-h-0 min-w-0 shrink-0 overflow-hidden" style={horizontal ? { width: firstPx ?? `${share * 100}%` } : { height: firstPx ?? `${share * 100}%` }}>
        {children[0]}
      </div>
      <div
        role="separator"
        tabIndex={0}
        aria-orientation={horizontal ? 'vertical' : 'horizontal'}
        aria-valuenow={Math.round(share * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Resize panels"
        title="Drag to resize · double-click to reset"
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onDoubleClick={() => setShare(initial)}
        className={cn('group flex shrink-0 items-center justify-center outline-none', horizontal ? 'w-2 cursor-col-resize' : 'h-2 cursor-row-resize')}
      >
        {/* a short grip at rest; the whole edge lights up while hovered or dragged */}
        <div className={cn('rounded-full transition-all duration-150 group-hover:bg-focus group-focus-visible:bg-focus',
          dragging ? 'bg-focus' : 'bg-line-strong',
          horizontal ? cn('w-px group-hover:h-full group-focus-visible:h-full', dragging ? 'h-full' : 'h-8')
            : cn('h-px group-hover:w-full group-focus-visible:w-full', dragging ? 'w-full' : 'w-8'))} />
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{children[1]}</div>
    </div>
  )
}
