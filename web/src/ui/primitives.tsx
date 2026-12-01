import type { ComponentProps, ReactNode } from 'react'
import clsx from 'clsx'
import * as SwitchPrimitive from '@radix-ui/react-switch'
import * as ToggleGroup from '@radix-ui/react-toggle-group'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import type { LucideIcon } from 'lucide-react'
import { TONE, type Tone } from './semantics'

export const cn = clsx

// ---------------------------------------------------------------- buttons
type ButtonProps = ComponentProps<'button'> & {
  variant?: 'default' | 'primary' | 'ghost'
  icon?: LucideIcon
  size?: 'sm' | 'md'
}

export function Button({ variant = 'default', icon: Icon, size = 'md', className, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors select-none',
        'disabled:pointer-events-none disabled:opacity-40',
        size === 'md' ? 'h-7 px-2.5 text-[13px]' : 'h-6 px-2 text-xs',
        variant === 'primary' && 'bg-slate-900 text-white shadow-xs hover:bg-slate-800',
        variant === 'default' && 'border border-slate-200 bg-white text-slate-700 shadow-xs hover:border-slate-300 hover:bg-slate-50',
        variant === 'ghost' && 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
        className,
      )}
      {...rest}
    >
      {Icon && <Icon className={size === 'md' ? 'size-3.5' : 'size-3'} strokeWidth={2} aria-hidden />}
      {children}
    </button>
  )
}

// ---------------------------------------------------------------- panels
interface PanelProps {
  title: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
}

export function Panel({ title, actions, children, className, bodyClassName }: PanelProps) {
  return (
    <section className={cn('flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white', className)}>
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-slate-200 bg-slate-50 px-3">
        <h2 className="text-xs font-semibold text-slate-700">{title}</h2>
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </header>
      <div className={cn('min-h-0 flex-1 overflow-auto scroll-thin', bodyClassName)}>{children}</div>
    </section>
  )
}

// ---------------------------------------------------------------- pills and badges
export function Pill({ tone = 'slate', children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title}
          className={cn('inline-flex h-[18px] shrink-0 items-center gap-1 rounded px-1.5 text-2xs font-semibold whitespace-nowrap ring-1 ring-inset', TONE[tone].pill, className)}>
      {children}
    </span>
  )
}

export function Dot({ tone }: { tone: Tone }) {
  return <span className={cn('inline-block size-1.5 shrink-0 rounded-full', TONE[tone].dot)} aria-hidden />
}

export function CountBadge({ children, tone = 'slate' }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={cn('num rounded px-1 text-2xs font-semibold', tone === 'slate' ? 'bg-slate-200/70 text-slate-600' : TONE[tone].pill)}>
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
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      className="inline-flex shrink-0 rounded-md bg-slate-100 p-0.5 ring-1 ring-slate-200 ring-inset"
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          title={o.title}
          className={cn(
            'rounded-[5px] font-medium whitespace-nowrap text-slate-500 transition-colors hover:text-slate-900',
            size === 'sm' ? 'h-5 px-2 text-xs' : 'h-6 px-2.5 text-[13px]',
            'data-[state=on]:bg-white data-[state=on]:text-slate-900 data-[state=on]:shadow-xs',
          )}
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  )
}

// ---------------------------------------------------------------- switch
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <SwitchPrimitive.Root
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
      className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-slate-300 transition-colors disabled:opacity-40 data-[state=checked]:bg-slate-900"
    >
      <SwitchPrimitive.Thumb className="block size-3 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-3.5" />
    </SwitchPrimitive.Root>
  )
}

// ---------------------------------------------------------------- tooltip
export const TooltipProvider = TooltipPrimitive.Provider

export function Tip({ content, children }: { content: ReactNode; children: ReactNode }) {
  return (
    <TooltipPrimitive.Root delayDuration={300}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content sideOffset={6}
          className="z-50 max-w-xs rounded-md bg-slate-900 px-2 py-1 text-xs text-white shadow-md">
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

// ---------------------------------------------------------------- KPI card
export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0 rounded-md border border-slate-200 bg-white px-3 py-2">
      <div className="truncate text-2xs font-medium tracking-wide text-slate-500 uppercase">{label}</div>
      <div className={cn('num mt-0.5 truncate text-lg leading-6 font-semibold', tone ? TONE[tone].text : 'text-slate-900')}>{value}</div>
      {sub && <div className="num truncate text-2xs text-slate-500">{sub}</div>}
    </div>
  )
}

// ---------------------------------------------------------------- empty state
export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
      <div className="flex size-8 items-center justify-center rounded-md border border-slate-200 bg-slate-50">
        <Icon className="size-4 text-slate-500" strokeWidth={1.75} aria-hidden />
      </div>
      <div className="text-[13px] font-medium text-slate-800">{title}</div>
      {children && <div className="max-w-sm text-xs leading-5 text-slate-500">{children}</div>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  )
}

// ---------------------------------------------------------------- tables
export const th = 'h-7 border-b border-slate-200 bg-slate-50 px-2 text-left text-2xs font-semibold tracking-wide text-slate-500 uppercase whitespace-nowrap'
export const td = 'h-7 border-b border-slate-100 px-2 whitespace-nowrap'
