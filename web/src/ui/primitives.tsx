import type { ComponentProps, ReactNode } from 'react'
import clsx from 'clsx'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import * as SwitchPrimitive from '@radix-ui/react-switch'
import * as ToggleGroup from '@radix-ui/react-toggle-group'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { X, type LucideIcon } from 'lucide-react'
import { TONE, type Tone } from './semantics'

export const cn = clsx

// ---------------------------------------------------------------- buttons
type ButtonProps = ComponentProps<'button'> & {
  variant?: 'default' | 'primary' | 'ghost'
  icon?: LucideIcon
  size?: 'sm' | 'md'
  joined?: 'left' | 'right'   // the first or second half of a two-button group: square inner corners
}

export function Button({ variant = 'default', icon: Icon, size = 'md', joined, className, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-1.5 font-medium whitespace-nowrap transition-colors select-none',
        joined === 'left' ? 'rounded-l' : joined === 'right' ? '-ml-px rounded-r' : 'rounded',
        'disabled:pointer-events-none disabled:opacity-35',
        size === 'md' ? 'h-7 px-2.5 text-[13px]' : 'h-6 px-2 text-xs',
        variant === 'primary' && 'bg-accent text-accent-fg hover:opacity-90',
        variant === 'default' && 'border border-line bg-elevated text-fg hover:border-line-strong hover:bg-hover',
        variant === 'ghost' && 'text-fg-2 hover:bg-hover hover:text-fg',
        className,
      )}
      {...rest}
    >
      {Icon && <Icon className={size === 'md' ? 'size-3.5' : 'size-3'} strokeWidth={2} aria-hidden />}
      {children}
    </button>
  )
}

// Icon-only: the label is both the accessible name and the tooltip (`tip` adds a shortcut or detail to the tooltip only).
export function IconButton({ icon: Icon, label, tip, size = 'md', className, ...rest }:
  ComponentProps<'button'> & { icon: LucideIcon; label: string; tip?: ReactNode; size?: 'sm' | 'md' }) {
  return (
    <Tip content={tip ?? label}>
      <button type="button" aria-label={label}
              className={cn('inline-flex shrink-0 items-center justify-center rounded text-fg-2 transition-colors hover:bg-hover hover:text-fg',
                size === 'md' ? 'size-7' : 'size-5', className)}
              {...rest}>
        <Icon className={size === 'md' ? 'size-4' : 'size-3'} strokeWidth={1.75} aria-hidden />
      </button>
    </Tip>
  )
}

// ---------------------------------------------------------------- run status: a neutral pill whose dot carries the state
export type RunState = 'ready' | 'running' | 'paused' | 'done' | 'error'
const STATE_DOT: Record<RunState, string> = { ready: 'bg-fg-2', running: 'bg-tgreen', paused: 'bg-tamber', done: 'bg-fg-3', error: 'bg-tred' }

export function StatusPill({ state, children }: { state: RunState; children: ReactNode }) {
  return (
    <span role="status" className={cn('inline-flex h-[18px] shrink-0 items-center gap-1.5 rounded bg-tslate-bg px-1.5 text-2xs font-medium whitespace-nowrap ring-1 ring-line ring-inset',
      state === 'error' ? 'text-tred' : 'text-fg')}>
      <span className={cn('size-1.5 shrink-0 rounded-full', STATE_DOT[state])} aria-hidden />
      {children}
    </span>
  )
}

// ---------------------------------------------------------------- replacement order, one form everywhere
// "LRU 1" / "FIFO 1": 1 is the most recently used (or loaded) entry; the highest number goes next.
export function RecencyRank({ policy, n }: { policy: 'lru' | 'fifo'; n: number }) {
  return (
    <Tip content={policy === 'lru' ? '1 = most recently used' : '1 = most recently loaded'}>
      <span className="num text-[10px] whitespace-nowrap text-fg-2">{policy.toUpperCase()} {n}</span>
    </Tip>
  )
}

// ---------------------------------------------------------------- section with a header
export function Section({ title, actions, children, className, bodyClassName }:
  { title: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return (
    <section className={cn('flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-line bg-surface', className)}>
      <header className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-1">
        <h3 className="shrink-0 text-xs font-medium text-fg-2">{title}</h3>
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </header>
      <div className={cn('min-h-0 flex-1 overflow-auto', bodyClassName)}>{children}</div>
    </section>
  )
}

// ---------------------------------------------------------------- pills and badges
export function Pill({ tone = 'slate', children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title}
          className={cn('inline-flex h-[18px] shrink-0 items-center gap-1 rounded px-1.5 text-2xs font-medium whitespace-nowrap ring-1 ring-inset', TONE[tone].pill, className)}>
      {children}
    </span>
  )
}

export function CountBadge({ children, tone = 'slate' }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={cn('num inline-flex h-4 min-w-4 items-center justify-center rounded px-1 text-2xs font-medium',
      tone === 'slate' ? 'bg-hover text-fg-2' : TONE[tone].pill)}>
      {children}
    </span>
  )
}

// ---------------------------------------------------------------- segmented control
interface SegmentedProps<T extends string> {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode; title?: string }[]
  label: string
  size?: 'sm' | 'md'
}

export function Segmented<T extends string>({ value, onChange, options, label, size = 'sm' }: SegmentedProps<T>) {
  return (
    <ToggleGroup.Root type="single" value={value} onValueChange={(v) => v && onChange(v as T)} aria-label={label}
                      className="inline-flex shrink-0 rounded border border-line bg-canvas p-px">
      {options.map((o) => (
        <ToggleGroup.Item key={o.value} value={o.value} title={o.title}
          className={cn('rounded-[3px] font-medium whitespace-nowrap text-fg-2 transition-colors hover:text-fg',
            size === 'sm' ? 'h-5 px-2 text-xs' : 'h-6 px-2.5 text-[13px]',
            'data-[state=on]:bg-hover data-[state=on]:text-fg')}>
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  )
}

// ---------------------------------------------------------------- switch
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <SwitchPrimitive.Root checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={label}
      className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-line bg-hover transition-colors disabled:opacity-35 data-[state=checked]:border-focus data-[state=checked]:bg-focus">
      <SwitchPrimitive.Thumb className="block size-3 translate-x-px rounded-full bg-fg-2 transition-transform data-[state=checked]:translate-x-[13px] data-[state=checked]:bg-white" />
    </SwitchPrimitive.Root>
  )
}

// ---------------------------------------------------------------- tooltip
export const TooltipProvider = TooltipPrimitive.Provider

export function Tip({ content, children }: { content: ReactNode; children: ReactNode }) {
  return (
    <TooltipPrimitive.Root delayDuration={350}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content sideOffset={6} collisionPadding={8}
          className="z-50 max-w-xs rounded-md border border-line bg-hover px-2 py-1.5 text-xs leading-4 text-fg shadow-lg shadow-black/20">
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

// Dialogs focus their own panel when they open (not the first button, which would pop up its tooltip);
// Tab still moves into the controls.
const focusPanel = (e: Event) => {
  e.preventDefault()
  ;(e.currentTarget as HTMLElement | null)?.focus()
}

// ---------------------------------------------------------------- drawer (slide-over)
export function Drawer({ open, onOpenChange, title, children, footer }:
  { open: boolean; onOpenChange: (v: boolean) => void; title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <DialogPrimitive.Content aria-describedby={undefined} onOpenAutoFocus={focusPanel}
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[520px] flex-col border-l border-line bg-surface focus:outline-none">
          <header className="flex h-11 shrink-0 items-center border-b border-line px-4">
            <DialogPrimitive.Title className="text-[13px] font-semibold">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <IconButton icon={X} label="Close" className="ml-auto" />
            </DialogPrimitive.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-auto">{children}</div>
          {footer}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

// ---------------------------------------------------------------- modal (centred dialog)
export function Modal({ open, onOpenChange, title, children, footer, width = 'max-w-md' }:
  { open: boolean; onOpenChange: (v: boolean) => void; title: string; children: ReactNode; footer?: ReactNode; width?: string }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <DialogPrimitive.Content aria-describedby={undefined} onOpenAutoFocus={focusPanel}
          className={cn('fixed top-1/2 left-1/2 z-50 w-[calc(100%-32px)] -translate-x-1/2 -translate-y-1/2 rounded-md border border-line bg-surface focus:outline-none', width)}>
          <header className="flex h-11 items-center border-b border-line px-4">
            <DialogPrimitive.Title className="text-[13px] font-semibold">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <IconButton icon={X} label="Close" className="ml-auto" />
            </DialogPrimitive.Close>
          </header>
          <div className="max-h-[70vh] overflow-auto px-4 py-3">{children}</div>
          {footer && <footer className="flex justify-end gap-2 border-t border-line px-4 py-2.5">{footer}</footer>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="num inline-flex h-5 min-w-5 items-center justify-center rounded border border-line bg-elevated px-1 text-2xs text-fg-2">{children}</kbd>
}

// ---------------------------------------------------------------- KPI
export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0 rounded-md border border-line bg-surface px-3 py-2">
      {/* the one stat-card style: 13px label, 24px value, optional 12px caption */}
      <div className="truncate text-[13px] leading-5 text-fg-2">{label}</div>
      <div className={cn('num truncate text-2xl leading-8 font-medium', tone ? TONE[tone].text : 'text-fg')}>{value}</div>
      {sub && <div className="truncate text-xs leading-4 text-fg-2">{sub}</div>}
    </div>
  )
}

// ---------------------------------------------------------------- empty state
export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <Icon className="size-5 text-fg-2" strokeWidth={1.5} aria-hidden />
      <div className="text-[13px] font-medium text-fg">{title}</div>
      {children && <div className="max-w-sm text-xs leading-5 text-fg-2">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

// ---------------------------------------------------------------- tables
export const th = 'h-7 border-b border-line bg-surface px-2 text-left text-2xs font-medium text-fg-2 whitespace-nowrap'
export const td = 'h-7 border-b border-line-subtle px-2 whitespace-nowrap'
