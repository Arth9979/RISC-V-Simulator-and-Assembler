// Documentation layout: page tree on the left, the article, and "On this page" on the right.
// Ctrl+K (or /) searches every section of every page.
import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeft, ArrowRight, ChevronDown, FileText, Hash, Search } from 'lucide-react'
import { cn, Kbd } from '../../ui/primitives'
import { PAGE, githubFile, href } from '../links'
import { DOCS, type DocPage } from './content'

const docHref = (d: DocPage, id?: string) => href(`docs/${d.slug}`) + (id ? `#${id}` : '')

export default function Docs() {
  const slug = PAGE.replace(/^docs\//, '')
  const index = Math.max(0, DOCS.findIndex((d) => d.slug === slug))
  const doc = DOCS[index]
  const [menu, setMenu] = useState(false)
  const [search, setSearch] = useState(false)

  // The page renders after the browser has tried to jump to #section, so jump once it exists.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    if (id) document.getElementById(id)?.scrollIntoView()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
        e.preventDefault()
        setSearch(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const nav = (
    <nav aria-label="Documentation" className="space-y-0.5">
      {DOCS.map((d) => (
        <a key={d.slug} href={docHref(d)} aria-current={d === doc ? 'page' : undefined}
           className={cn('block rounded-md px-3 py-1.5 text-sm transition-colors',
             d === doc ? 'bg-hover font-medium text-fg' : 'text-fg-2 hover:bg-hover/60 hover:text-fg')}>
          {d.title}
        </a>
      ))}
    </nav>
  )

  return (
    <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-10 xl:grid-cols-[220px_minmax(0,1fr)_200px]">
      {/* page tree */}
      <aside className="sticky top-[52px] hidden h-[calc(100dvh-52px)] overflow-y-auto py-8 pr-2 scroll-thin lg:block">
        <SearchButton onClick={() => setSearch(true)} />
        <p className="mt-6 mb-2 px-3 text-xs font-medium text-fg-3">Guides</p>
        {nav}
      </aside>

      {/* phone and tablet: page menu */}
      <div className="sticky top-[52px] z-30 -mx-4 border-b border-line-subtle bg-canvas/95 px-4 backdrop-blur-sm sm:-mx-6 sm:px-6 lg:hidden">
        <div className="flex h-11 items-center gap-2">
          <button type="button" onClick={() => setMenu(!menu)} aria-expanded={menu}
                  className="flex min-w-0 flex-1 items-center gap-2 text-sm text-fg">
            <span className="truncate">{doc.title}</span>
            <ChevronDown className={cn('size-4 shrink-0 text-fg-3 transition-transform', menu && 'rotate-180')} aria-hidden />
          </button>
          <button type="button" onClick={() => setSearch(true)} aria-label="Search the docs"
                  className="inline-flex size-8 items-center justify-center rounded text-fg-2 hover:bg-hover hover:text-fg">
            <Search className="size-4" strokeWidth={1.75} />
          </button>
        </div>
        {menu && <div className="pb-3">{nav}</div>}
      </div>

      {/* article */}
      <main className="min-w-0 py-8 lg:py-12">
        <article className="prose-doc max-w-[70ch]">
          <p className="!mt-0 text-sm text-fg-3">Docs{doc.slug && <> <span aria-hidden>/</span> {doc.title}</>}</p>
          <h1 className="!mt-2">{doc.title}</h1>
          <p className="text-lg leading-8 text-fg-2">{doc.summary}</p>
          <doc.Body />
        </article>
        <nav className="mt-14 grid max-w-[70ch] gap-3 border-t border-line-subtle pt-6 sm:grid-cols-2" aria-label="Previous and next">
          {index > 0 ? <PrevNext d={DOCS[index - 1]} dir="prev" /> : <span />}
          {index < DOCS.length - 1 && <PrevNext d={DOCS[index + 1]} dir="next" />}
        </nav>
        <p className="mt-8 text-xs text-fg-3">
          Found a mistake? <a className="underline hover:text-fg" href={githubFile('web/src/site/docs/content.tsx')}>Edit this page on GitHub</a>.
        </p>
      </main>

      {/* on this page */}
      <aside className="sticky top-[52px] hidden h-[calc(100dvh-52px)] overflow-y-auto py-12 scroll-thin xl:block">
        <Toc key={doc.slug} />
      </aside>

      <SearchDialog open={search} onOpenChange={setSearch} />
    </div>
  )
}

function PrevNext({ d, dir }: { d: DocPage; dir: 'prev' | 'next' }) {
  return (
    <a href={docHref(d)} className={cn('group rounded-lg border border-line-subtle p-4 transition-colors hover:border-line', dir === 'next' && 'sm:text-right')}>
      <span className={cn('flex items-center gap-1 text-xs text-fg-3', dir === 'next' && 'sm:justify-end')}>
        {dir === 'prev' && <ArrowLeft className="size-3.5" aria-hidden />}{dir === 'prev' ? 'Previous' : 'Next'}
        {dir === 'next' && <ArrowRight className="size-3.5" aria-hidden />}
      </span>
      <span className="mt-1 block text-sm font-medium text-fg">{d.title}</span>
    </a>
  )
}

function SearchButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
            className="flex h-9 w-full items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm text-fg-3 transition-colors hover:border-line-strong">
      <Search className="size-4" strokeWidth={1.75} aria-hidden />
      Search
      <span className="ml-auto flex gap-0.5"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span>
    </button>
  )
}

// ---------------------------------------------------------------- on this page
function Toc() {
  const [items, setItems] = useState<{ id: string; text: string; level: number }[]>([])
  const [active, setActive] = useState('')
  useEffect(() => {
    const hs = [...document.querySelectorAll<HTMLElement>('.prose-doc h2[id], .prose-doc h3[id]')]
    setItems(hs.map((h) => ({ id: h.id, text: h.firstChild?.textContent ?? h.textContent ?? '', level: h.tagName === 'H2' ? 2 : 3 })))
    const onScroll = () => {
      let current = hs[0]?.id ?? ''
      for (const h of hs) if (h.getBoundingClientRect().top < 120) current = h.id
      setActive(current)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  if (!items.length) return null
  return (
    <nav aria-label="On this page">
      <p className="mb-3 text-xs font-medium text-fg-2">On this page</p>
      <ul className="space-y-1.5 border-l border-line-subtle">
        {items.map((i) => (
          <li key={i.id}>
            <a href={`#${i.id}`}
               className={cn('-ml-px block border-l py-0.5 text-[13px] leading-5 transition-colors', i.level === 3 ? 'pl-6' : 'pl-3',
                 active === i.id ? 'border-fg text-fg' : 'border-transparent text-fg-3 hover:text-fg-2')}>
              {i.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

// ---------------------------------------------------------------- search
interface Entry { doc: DocPage; id?: string; title: string; text: string }

/** Every section of every page: the pages are rendered off-screen once and split at their headings. */
function buildIndex(): Entry[] {
  const out: Entry[] = []
  for (const doc of DOCS) {
    const el = document.createElement('div')
    const root = createRoot(el)
    flushSync(() => root.render(<doc.Body />))
    let current: Entry = { doc, title: doc.title, text: doc.summary }
    out.push(current)
    for (const node of el.children) {
      if (/^H[23]$/.test(node.tagName) && node.id) {
        current = { doc, id: node.id, title: node.firstChild?.textContent ?? '', text: '' }
        out.push(current)
      } else current.text += ' ' + (node.textContent ?? '')
    }
    root.unmount()
  }
  return out
}

function snippet(text: string, words: string[]) {
  const t = text.replace(/\s+/g, ' ').trim()
  const lower = t.toLowerCase()
  const at = Math.max(0, ...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0).slice(0, 1))
  const start = Math.max(0, at - 40)
  return (start > 0 ? '…' : '') + t.slice(start, start + 140) + (start + 140 < t.length ? '…' : '')
}

function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState<Entry[] | null>(null)
  const [selected, setSelected] = useState(0)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (open && !index) setTimeout(() => setIndex(buildIndex()), 0)
  }, [open, index])

  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!index) return []
    if (!words.length) return index.filter((e) => !e.id)
    return index
      .map((e) => {
        const title = e.title.toLowerCase()
        const body = (e.doc.title + ' ' + e.text).toLowerCase()
        if (!words.every((w) => title.includes(w) || body.includes(w))) return null
        return { e, score: words.filter((w) => title.includes(w)).length * 10 - (e.id ? 0 : 1) }
      })
      .filter((r): r is { e: Entry; score: number } => r !== null)
      .sort((a, b) => b.score - a.score)
      .slice(0, 30)
      .map((r) => r.e)
  }, [index, query])
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)

  useEffect(() => setSelected(0), [query])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${selected}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  const go = (e: Entry | undefined) => {
    if (!e) return
    onOpenChange(false)
    window.location.href = docHref(e.doc, e.id)
  }

  return (
    <Dialog.Root open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) setQuery('') }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content aria-describedby={undefined}
          className="fixed top-[10vh] left-1/2 z-50 flex max-h-[75vh] w-[calc(100%-24px)] max-w-xl -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line bg-surface focus:outline-none">
          <Dialog.Title className="sr-only">Search the documentation</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-line px-4">
            <Search className="size-4 shrink-0 text-fg-3" aria-hidden />
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the docs"
                   aria-label="Search the docs" role="combobox" aria-expanded aria-controls="doc-results"
                   aria-activedescendant={results.length ? `doc-result-${selected}` : undefined}
                   onKeyDown={(e) => {
                     if (e.key === 'ArrowDown') { e.preventDefault(); setSelected((s) => Math.min(s + 1, results.length - 1)) }
                     else if (e.key === 'ArrowUp') { e.preventDefault(); setSelected((s) => Math.max(s - 1, 0)) }
                     else if (e.key === 'Enter') { e.preventDefault(); go(results[selected]) }
                   }}
                   className="h-12 min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-3" />
            <Kbd>Esc</Kbd>
          </div>
          <ul ref={list} id="doc-results" role="listbox" className="overflow-y-auto p-2 scroll-thin">
            {!index && <li className="px-3 py-6 text-center text-sm text-fg-3">Indexing…</li>}
            {index && !results.length && <li className="px-3 py-6 text-center text-sm text-fg-3">No results for “{query}”.</li>}
            {results.map((e, i) => (
              <li key={`${e.doc.slug}#${e.id ?? ''}`} id={`doc-result-${i}`} data-i={i} role="option" aria-selected={i === selected}>
                <a href={docHref(e.doc, e.id)} onMouseMove={() => setSelected(i)} onClick={(ev) => { ev.preventDefault(); go(e) }}
                   className={cn('flex gap-3 rounded-md px-3 py-2', i === selected && 'bg-hover')}>
                  {e.id ? <Hash className="mt-0.5 size-4 shrink-0 text-fg-3" aria-hidden /> : <FileText className="mt-0.5 size-4 shrink-0 text-fg-3" aria-hidden />}
                  <span className="min-w-0">
                    <span className="block text-sm text-fg">{e.title}{e.id && <span className="text-fg-3"> · {e.doc.title}</span>}</span>
                    {words.length > 0 && e.text.trim() && <span className="mt-0.5 block truncate text-xs text-fg-3">{snippet(e.text, words)}</span>}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
