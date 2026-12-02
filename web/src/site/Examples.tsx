// Example gallery: every program in examples/, filterable by topic, each opening in the simulator with its
// recommended configuration.
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, ChevronDown, Terminal } from 'lucide-react'
import { EXAMPLES, PROCESS_EXAMPLE, TOPICS, optionFlags, type Topic } from '../examples'
import { cn } from '../ui/primitives'
import { appLink, githubFile } from './links'
import { CodeBlock, PageHeader, Tag } from './ui'

const PREVIEW = 8 // lines shown before "Show all"

function useTopic(): [Topic | 'All', (t: Topic | 'All') => void] {
  const read = () => {
    const t = new URLSearchParams(window.location.search).get('topic')
    return (TOPICS.find((x) => x === t) ?? 'All') as Topic | 'All'
  }
  const [topic, setTopic] = useState(read)
  useEffect(() => {
    const on = () => setTopic(read())
    window.addEventListener('popstate', on)
    return () => window.removeEventListener('popstate', on)
  }, [])
  return [topic, (t) => {
    setTopic(t)
    const url = new URL(window.location.href)
    if (t === 'All') url.searchParams.delete('topic')
    else url.searchParams.set('topic', t)
    window.history.pushState(null, '', url)
  }]
}

export default function Examples() {
  const [topic, setTopic] = useTopic()
  const shown = EXAMPLES.filter((e) => topic === 'All' || e.topics.includes(topic))
  const showProcesses = topic === 'All' || PROCESS_EXAMPLE.topics.includes(topic)

  return (
    <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6 md:py-16">
      <PageHeader eyebrow="Examples" title="Programs that show the machine at work">
        Each one demonstrates a specific behaviour. Open it in the simulator with its recommended settings, then step
        through it or change the configuration and compare.
      </PageHeader>

      <div className="-mx-4 mt-10 flex gap-2 overflow-x-auto px-4 pb-1 scroll-thin sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label="Filter by topic">
        {(['All', ...TOPICS] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTopic(t)} aria-pressed={topic === t}
                  className={cn('h-8 shrink-0 rounded-full border px-3.5 text-sm transition-colors',
                    topic === t ? 'border-fg bg-fg text-canvas' : 'border-line text-fg-2 hover:border-line-strong hover:text-fg')}>
            {t}
          </button>
        ))}
      </div>

      <div className="mt-8 grid gap-4 md:grid-cols-2">
        {shown.map((ex) => (
          <Card key={ex.id} title={ex.title} summary={ex.summary} file={`examples/${ex.id}.asm`}
                tags={[...ex.topics.map((t) => ({ t, mono: false })), ...optionFlags(ex.options).map((t) => ({ t, mono: true }))]}
                source={ex.source}
                action={<a href={appLink(ex.id)} className="btn-primary h-9 px-3.5 text-sm">Open in Simulator <ArrowRight className="size-4" aria-hidden /></a>} />
        ))}
        {showProcesses && (
          <Card title={PROCESS_EXAMPLE.title} summary={PROCESS_EXAMPLE.summary} file="examples/processes/"
                tags={[...PROCESS_EXAMPLE.topics.map((t) => ({ t, mono: false })), { t: '--quantum 50', mono: true }]}
                source={PROCESS_EXAMPLE.files.map((f) => `# ---- ${f.name}\n${f.source}`).join('\n')}
                action={
                  <div className="w-full space-y-3">
                    <a href={appLink(PROCESS_EXAMPLE.id)} className="btn-primary h-9 px-3.5 text-sm">Open in Simulator <ArrowRight className="size-4" aria-hidden /></a>
                    <p className="flex items-center gap-1.5 pt-1 text-xs text-fg-3"><Terminal className="size-3.5" aria-hidden /> Or on the command line:</p>
                    <CodeBlock lang="shell" code={`$ ${PROCESS_EXAMPLE.command}`} />
                  </div>
                } />
        )}
      </div>
    </main>
  )
}

function Card({ title, summary, tags, source, file, action }:
  { title: string; summary: string; tags: { t: string; mono: boolean }[]; source: string; file: string; action: ReactNode }) {
  const [all, setAll] = useState(false)
  const lines = source.replace(/\n$/, '').split('\n')
  return (
    <article className="flex min-w-0 flex-col rounded-xl border border-line-subtle bg-surface">
      <div className="p-5 pb-4">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-medium text-fg">{title}</h2>
          <a href={githubFile(file)} className="num shrink-0 pt-0.5 text-xs text-fg-3 hover:text-fg">{file.replace('examples/', '')}</a>
        </div>
        <p className="mt-1.5 text-sm leading-6 text-fg-2">{summary}</p>
        <div className="mt-3 flex flex-wrap gap-1.5">{tags.map(({ t, mono }) => <Tag key={t} mono={mono}>{t}</Tag>)}</div>
      </div>
      <div className="mx-5 flex-1">
        <CodeBlock lang="asm" code={source} maxLines={all ? undefined : PREVIEW} className="bg-canvas" />
        {lines.length > PREVIEW && (
          <button type="button" onClick={() => setAll(!all)} aria-expanded={all}
                  className="mt-1.5 flex items-center gap-1 text-xs text-fg-3 hover:text-fg">
            <ChevronDown className={cn('size-3.5 transition-transform', all && 'rotate-180')} aria-hidden />
            {all ? 'Show less' : `Show all ${lines.length} lines`}
          </button>
        )}
      </div>
      <div className="flex p-5 pt-4">{action}</div>
    </article>
  )
}
