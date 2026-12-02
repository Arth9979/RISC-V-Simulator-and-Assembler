// Header and footer shared by every website page.
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowUpRight, Menu, Moon, Sun, X } from 'lucide-react'
import { cn } from '../ui/primitives'
import { GITHUB, PAGE, appLink, href } from './links'

const NAV = [
  { label: 'Docs', path: 'docs/' },
  { label: 'Examples', path: 'examples/' },
  { label: 'About', path: 'about/' },
]

function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('rvsim.theme', theme)
    } catch {
      /* not remembered */
    }
  }, [theme])
  return [theme, () => setTheme((t) => (t === 'light' ? 'dark' : 'light'))]
}

export function Logo() {
  return (
    <a href={href('')} className="flex items-center gap-2.5 text-fg">
      <span className="num flex size-7 items-center justify-center rounded-[5px] border border-line-strong text-[11px] font-semibold">RV</span>
      <span className="text-[15px] font-medium tracking-tight">RISC-V Simulator</span>
    </a>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [theme, toggleTheme] = useTheme()
  const current = (path: string) => PAGE.startsWith(path)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <div className="site flex min-h-dvh flex-col">
      <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="sticky top-0 z-40 border-b border-line-subtle bg-canvas/95 backdrop-blur-sm">
        <div className="mx-auto flex h-[52px] max-w-6xl items-center gap-6 px-4 sm:px-6">
          <Logo />
          <nav className="mx-auto hidden items-center gap-1 md:flex" aria-label="Main">
            {NAV.map((n) => (
              <a key={n.path} href={href(n.path)} aria-current={current(n.path) ? 'page' : undefined}
                 className={cn('rounded px-3 py-1.5 text-sm transition-colors', current(n.path) ? 'text-fg' : 'text-fg-2 hover:text-fg')}>
                {n.label}
              </a>
            ))}
            <a href={GITHUB} className="flex items-center gap-1 rounded px-3 py-1.5 text-sm text-fg-2 transition-colors hover:text-fg">
              GitHub <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          </nav>
          <div className="ml-auto flex items-center gap-2 md:ml-0">
            <button type="button" onClick={toggleTheme} aria-label={theme === 'light' ? 'Dark theme' : 'Light theme'}
                    className="hidden size-8 items-center justify-center rounded text-fg-2 transition-colors hover:bg-hover hover:text-fg sm:inline-flex">
              {theme === 'light' ? <Moon className="size-4" strokeWidth={1.75} /> : <Sun className="size-4" strokeWidth={1.75} />}
            </button>
            <a href={appLink()} className="btn-primary h-8 px-3 text-sm">
              <span className="hidden sm:inline">Launch Simulator</span><span className="sm:hidden">Launch</span>
            </a>
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="mobile-nav" aria-label="Menu"
                    className="inline-flex size-8 items-center justify-center rounded text-fg-2 hover:bg-hover hover:text-fg md:hidden">
              {open ? <X className="size-5" strokeWidth={1.75} /> : <Menu className="size-5" strokeWidth={1.75} />}
            </button>
          </div>
        </div>
        {open && (
          <nav id="mobile-nav" className="border-t border-line-subtle bg-canvas px-4 pb-4 md:hidden" aria-label="Main">
            {[...NAV.map((n) => ({ ...n, url: href(n.path) })), { label: 'GitHub', path: '', url: GITHUB }].map((n) => (
              <a key={n.label} href={n.url} className="flex h-12 items-center justify-between border-b border-line-subtle text-[15px] text-fg">
                {n.label}
                {n.label === 'GitHub' && <ArrowUpRight className="size-4 text-fg-3" aria-hidden />}
              </a>
            ))}
            <button type="button" onClick={toggleTheme} className="flex h-12 w-full items-center justify-between text-[15px] text-fg-2">
              {theme === 'light' ? 'Dark theme' : 'Light theme'}
              {theme === 'light' ? <Moon className="size-4" strokeWidth={1.75} /> : <Sun className="size-4" strokeWidth={1.75} />}
            </button>
          </nav>
        )}
      </header>

      <div id="content" className="flex-1">{children}</div>

      <footer className="border-t border-line-subtle">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 sm:px-6 md:grid-cols-[1.5fr_1fr_1fr_1fr]">
          <div className="space-y-3">
            <Logo />
            <p className="max-w-xs text-sm leading-6 text-fg-3">
              An RV32IM assembler and simulator. One C++17 core, compiled natively and to WebAssembly.
            </p>
          </div>
          <FooterColumn title="Simulator" links={[['Launch', appLink()], ['Examples', href('examples/')], ['Load-use loop', appLink('loop')]]} />
          <FooterColumn title="Docs" links={[['Assembly language', href('docs/assembly/')], ['CPU and pipeline', href('docs/pipeline/')],
            ['Virtual memory', href('docs/virtual-memory/')], ['CLI reference', href('docs/cli/')]]} />
          <FooterColumn title="Project" links={[['About', href('about/')], ['Source on GitHub', GITHUB], ['Report an issue', `${GITHUB}/issues`]]} />
        </div>
      </footer>
    </div>
  )
}

function FooterColumn({ title, links }: { title: string; links: [string, string][] }) {
  return (
    <div>
      <h2 className="mb-3 text-xs font-medium text-fg-2">{title}</h2>
      <ul className="space-y-2">
        {links.map(([label, url]) => (
          <li key={label}><a href={url} className="text-sm text-fg-3 transition-colors hover:text-fg">{label}</a></li>
        ))}
      </ul>
    </div>
  )
}
