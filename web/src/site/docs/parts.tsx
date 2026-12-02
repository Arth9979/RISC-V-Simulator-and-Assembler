// Small components the documentation pages are written with.
import type { ReactNode } from 'react'
import { ArrowRight, Info, TriangleAlert } from 'lucide-react'
import { cn } from '../../ui/primitives'
import { appLink } from '../links'

export function H2({ id, children }: { id: string; children: ReactNode }) {
  return <h2 id={id} className="group">{children}<Anchor id={id} /></h2>
}
export function H3({ id, children }: { id: string; children: ReactNode }) {
  return <h3 id={id} className="group">{children}<Anchor id={id} /></h3>
}
function Anchor({ id }: { id: string }) {
  return (
    <a href={`#${id}`} aria-label="Link to this section"
       className="ml-2 font-normal !text-fg-3 !no-underline opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100">#</a>
  )
}

/** A table that scrolls sideways on narrow screens instead of squeezing its columns. */
export function Table({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 scroll-thin sm:mx-0 sm:px-0">
      <table className="doc-table">
        <thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

export function Callout({ kind = 'note', title, children }: { kind?: 'note' | 'warning'; title?: string; children: ReactNode }) {
  const Icon = kind === 'note' ? Info : TriangleAlert
  return (
    <aside className={cn('flex gap-3 rounded-lg border px-4 py-3 text-sm leading-6',
      kind === 'note' ? 'border-line bg-surface' : 'border-tamber/30 bg-tamber-bg')}>
      <Icon className={cn('mt-1 size-4 shrink-0', kind === 'note' ? 'text-tblue' : 'text-tamber')} aria-hidden />
      <div className="min-w-0">{title && <p className="font-medium text-fg">{title}</p>}<div className="text-fg-2">{children}</div></div>
    </aside>
  )
}

/** "Try in Simulator": opens an example with its recommended settings. */
export function Try({ example, children }: { example: string; children: ReactNode }) {
  return (
    <p>
      <a href={appLink(example)} className="btn-secondary h-9 px-3 text-sm !no-underline">
        {children} <ArrowRight className="size-4" aria-hidden />
      </a>
    </p>
  )
}

export const C = ({ children }: { children: ReactNode }) => <code>{children}</code>
