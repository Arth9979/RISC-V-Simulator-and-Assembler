// What the site's live demos share: a simulator worker started the first time the demo scrolls into view and
// stopped when it unmounts, a timer that only ticks while the demo is on screen, and the window they sit in.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowRight, type LucideIcon } from 'lucide-react'
import { SimulatorClient } from '../../sim/client'
import { cn } from '../../ui/primitives'

/** True while the element is at least partly on screen and the tab is visible. */
export function useOnScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let onScreen = false
    const update = () => setVisible(onScreen && document.visibilityState === 'visible')
    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting
      update()
    }, { threshold: 0.15 })
    io.observe(el)
    document.addEventListener('visibilitychange', update)
    return () => {
      io.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [ref])
  return visible
}

/**
 * A simulator worker for one demo, created the first time `visible` is true. `setup` runs once it exists
 * (load a program, say). `failed` is set if WebAssembly or module workers are missing, or any call throws.
 */
export function useDemoClient(visible: boolean, setup: (c: SimulatorClient) => Promise<void>) {
  const client = useRef<SimulatorClient | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const setupRef = useRef(setup)
  setupRef.current = setup
  useEffect(() => {
    if (!visible || client.current) return
    try {
      client.current = new SimulatorClient()
    } catch {
      setFailed(true)
      return
    }
    setupRef.current(client.current).then(() => setReady(true), () => setFailed(true))
  }, [visible])
  useEffect(() => () => {
    client.current?.dispose()
    client.current = null
  }, [])
  const guard = (p: Promise<unknown>) => { p.catch(() => setFailed(true)) }
  return { client, ready, failed, guard }
}

/** Calls `tick` every `delay` ms (or whatever it returns) while `active`; waits for each tick to finish. */
export function useTicker(active: boolean, tick: () => Promise<number | void>, delay: number) {
  const tickRef = useRef(tick)
  tickRef.current = tick
  useEffect(() => {
    if (!active) return
    let timer = 0
    let cancelled = false
    const run = () => {
      tickRef.current().then((next) => {
        if (!cancelled) timer = window.setTimeout(run, typeof next === 'number' ? next : delay)
      }, () => {})
    }
    timer = window.setTimeout(run, delay)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [active, delay])
}

export const prefersMotion = () => typeof window === 'undefined' || !window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The demo window: a bar with a title (or tabs), status, controls and a link into the simulator. */
export function DemoShell({ boxRef, title, status, controls, open, failed, children, className }: {
  boxRef: RefObject<HTMLDivElement | null>
  title: ReactNode
  status?: ReactNode
  controls?: ReactNode
  open: string
  failed: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div ref={boxRef} className={cn('not-prose overflow-hidden rounded-xl border border-line bg-surface text-fg', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2">
        {title}
        <span className="num ml-auto text-2xs text-fg-3" aria-live="off">{status}</span>
        {controls && <div className="flex items-center gap-1">{controls}</div>}
        <a href={open} className="btn-secondary h-7 px-2.5 text-xs">
          Open in Simulator <ArrowRight className="size-3.5" aria-hidden />
        </a>
      </div>
      {failed
        ? <p className="p-6 text-sm text-fg-3">The simulator could not start in this browser. It needs WebAssembly and module workers.</p>
        : children}
    </div>
  )
}

export function DemoTitle({ name, detail }: { name: string; detail?: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-3">
      <span className="num text-xs text-fg">{name}</span>
      {detail && <span className="num hidden truncate text-2xs text-fg-3 sm:inline">{detail}</span>}
    </span>
  )
}

export function DemoButton({ label, onClick, icon: Icon, disabled }: { label: string; onClick: () => void; icon: LucideIcon; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} disabled={disabled}
            className="inline-flex size-7 items-center justify-center rounded text-fg-2 transition-colors hover:bg-hover hover:text-fg disabled:opacity-40">
      <Icon className="size-3.5" strokeWidth={2} aria-hidden />
    </button>
  )
}

/** Small text choice used inside demo bars. */
export function Choice<T extends string | number>({ label, value, options, onChange }:
  { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <span className="flex items-center gap-1.5 text-2xs text-fg-3">
      <span>{label}</span>
      <span className="inline-flex rounded border border-line bg-canvas p-px" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={String(o.value)} type="button" onClick={() => onChange(o.value)} aria-pressed={o.value === value}
                  className={cn('num h-5 rounded-[3px] px-1.5 text-2xs whitespace-nowrap transition-colors',
                    o.value === value ? 'bg-hover text-fg' : 'text-fg-3 hover:text-fg')}>
            {o.label}
          </button>
        ))}
      </span>
    </span>
  )
}
