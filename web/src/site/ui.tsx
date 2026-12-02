// Building blocks shared by the website pages: highlighted code, copy buttons, terminal tabs, headings.
import { useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import { cn } from '../ui/primitives'

// ---------------------------------------------------------------- syntax highlighting (static, no editor)
const REGISTER = /^(x([12]?\d|3[01])|zero|ra|sp|gp|tp|fp|t[0-6]|s([0-9]|1[01])|a[0-7])$/

/** RISC-V assembly, coloured like the simulator's editor. */
export function highlightAsm(line: string): ReactNode[] {
  const out: ReactNode[] = []
  let rest = line
  let first = true
  let k = 0
  const push = (text: string, color?: string) =>
    out.push(color ? <span key={k++} style={{ color: `var(--syntax-${color})` }}>{text}</span> : text)
  while (rest.length) {
    let m: RegExpMatchArray | null
    if ((m = rest.match(/^\s+/))) push(m[0])
    else if (rest[0] === '#') { push(rest, 'comment'); break }
    else if ((m = rest.match(/^"(?:[^"\\]|\\.)*"?|^'(?:[^'\\]|\\.)'?/))) push(m[0], 'string')
    else if ((m = rest.match(/^[A-Za-z_.$][\w.$]*\s*:/))) push(m[0], 'label')
    else if ((m = rest.match(/^%(hi|lo)\b/))) push(m[0], 'directive')
    else if ((m = rest.match(/^-?(0x[0-9a-fA-F]+|0b[01]+|\d+)\b/))) push(m[0], 'number')
    else if ((m = rest.match(/^\.?[A-Za-z_][\w.$]*/))) {
      const w = m[0]
      if (first) { push(w, w.startsWith('.') ? 'directive' : 'mnemonic'); first = false }
      else push(w, REGISTER.test(w) ? 'register' : undefined)
    } else if ((m = rest.match(/^./))) push(m[0])
    rest = rest.slice(m![0].length)
  }
  return out
}

/** Shell lines: `$ command --flags` lines are commands, everything else is output. */
function highlightShell(line: string): ReactNode {
  if (!line.startsWith('$ ')) return <span className="text-fg-2">{line}</span>
  const parts = line.slice(2).split(/(\s+)/)
  return (
    <>
      <span className="text-fg-3 select-none">$ </span>
      {parts.map((p, i) => (
        <span key={i} className={i === 0 ? 'text-fg' : p.startsWith('-') ? 'text-tpurple' : 'text-fg'}>{p}</span>
      ))}
    </>
  )
}

export function CopyButton({ text, className, label = 'Copy' }: { text: string; className?: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" aria-label={done ? 'Copied' : label} title={done ? 'Copied' : label}
            onClick={() => {
              navigator.clipboard?.writeText(text).then(() => {
                setDone(true)
                setTimeout(() => setDone(false), 1500)
              }).catch(() => {})
            }}
            className={cn('inline-flex size-7 items-center justify-center rounded text-fg-3 transition-colors hover:bg-hover hover:text-fg', className)}>
      {done ? <Check className="size-3.5 text-tgreen" /> : <Copy className="size-3.5" />}
    </button>
  )
}

type Lang = 'asm' | 'shell' | 'text'

/** A code block with a copy button. For shell blocks only the `$` command lines are copied. */
export function CodeBlock({ code, lang = 'text', title, className, maxLines }:
  { code: string; lang?: Lang; title?: ReactNode; className?: string; maxLines?: number }) {
  const lines = code.replace(/\n$/, '').split('\n')
  const shown = maxLines ? lines.slice(0, maxLines) : lines
  const copy = lang === 'shell' ? lines.filter((l) => l.startsWith('$ ')).map((l) => l.slice(2)).join('\n') : code
  return (
    <div className={cn('overflow-hidden rounded-lg border border-line-subtle bg-surface', className)}>
      {title !== undefined && (
        <div className="flex h-9 items-center justify-between border-b border-line-subtle pr-1 pl-3">
          <span className="num truncate text-xs text-fg-3">{title}</span>
          <CopyButton text={copy} />
        </div>
      )}
      <div className="relative">
        {title === undefined && <CopyButton text={copy} className="absolute top-1.5 right-1.5 bg-surface" />}
        <pre className="overflow-x-auto p-3.5 pr-10 font-mono text-[13px] leading-[1.6] scroll-thin">
          {shown.map((l, i) => (
            <div key={i} className="min-h-[1lh] whitespace-pre">
              {lang === 'asm' ? highlightAsm(l) : lang === 'shell' ? highlightShell(l) : <span className="text-fg-2">{l}</span>}
            </div>
          ))}
        </pre>
      </div>
    </div>
  )
}

/** A terminal window with one tab per command. */
export function TerminalTabs({ tabs, className }: { tabs: { name: string; code: string }[]; className?: string }) {
  const [active, setActive] = useState(0)
  const tab = tabs[active]
  return (
    <div className={cn('overflow-hidden rounded-lg border border-line-subtle bg-surface', className)}>
      <div className="flex items-center border-b border-line-subtle pr-1" role="tablist" aria-label="Commands">
        {tabs.map((t, i) => (
          <button key={t.name} type="button" role="tab" aria-selected={i === active} onClick={() => setActive(i)}
                  className={cn('-mb-px h-9 border-b px-3 font-mono text-xs transition-colors',
                    i === active ? 'border-fg text-fg' : 'border-transparent text-fg-3 hover:text-fg-2')}>
            {t.name}
          </button>
        ))}
        <CopyButton className="ml-auto" text={tab.code.split('\n').filter((l) => l.startsWith('$ ')).map((l) => l.slice(2)).join('\n')} />
      </div>
      <pre role="tabpanel" className="h-[300px] overflow-auto p-3.5 font-mono text-[12.5px] leading-[1.65] scroll-thin">
        {tab.code.split('\n').map((l, i) => <div key={i} className="min-h-[1lh] whitespace-pre">{highlightShell(l)}</div>)}
      </pre>
    </div>
  )
}

export function PageHeader({ eyebrow, title, children }: { eyebrow: string; title: ReactNode; children?: ReactNode }) {
  return (
    <header className="max-w-3xl">
      <p className="eyebrow">{eyebrow}</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight text-fg sm:text-4xl">{title}</h1>
      {children && <p className="mt-4 text-base leading-7 text-fg-2 sm:text-lg">{children}</p>}
    </header>
  )
}

export function Tag({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <span className={cn('inline-flex h-6 items-center rounded border border-line-subtle px-2 text-xs whitespace-nowrap text-fg-2', mono && 'font-mono')}>
      {children}
    </span>
  )
}
