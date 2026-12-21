// How the last memory reference was translated, left to right: the virtual address split into page number and
// offset, the TLB, the page table (or the page fault that brought the page in), and the physical address made
// of the frame and the same offset. References are translated when their instruction reaches MEM.
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn, Section } from '../ui/primitives'
import { pidTone, TONE, type Tone } from '../ui/semantics'
import { hex, shortHex } from '../format'
import type { Cycle, Translation } from '../sim/types'

const KIND = { read: 'data read', write: 'data write', fetch: 'instruction fetch' } as const

interface Props {
  history: Cycle[]
  pageSize: number
  tlbEntries: number
  multi: boolean
  regionOf: (pid: number, vpn: number) => string
}

export function TranslationFlow({ history, pageSize, tlbEntries, multi, regionOf }: Props) {
  // the most recent cycle with a translation (a bubble or stall in MEM translates nothing)
  let cycle: Cycle | undefined
  for (let i = history.length - 1; i >= 0 && i >= history.length - 512; i--) if (history[i].xlate) { cycle = history[i]; break }
  // the data reference says more than the instruction's own fetch, which is usually a TLB hit on the code page
  const x = cycle?.xlate?.data ?? cycle?.xlate?.fetch
  const latest = history.at(-1)?.cycle
  const digits = Math.max(1, Math.ceil(Math.log2(pageSize) / 4))
  const offset = x ? '0x' + (x.vaddr & (pageSize - 1)).toString(16).padStart(digits, '0') : ''

  const title = (
    <span className="flex min-w-0 items-center gap-2">
      Address translation
      {cycle && x && (
        <span className="num flex min-w-0 items-center gap-1.5 font-normal text-fg-2">
          {multi && <span className={cn('rounded-[3px] px-1 text-[10px] leading-4 font-semibold', TONE[pidTone(cycle.pid)].soft, TONE[pidTone(cycle.pid)].text)}>P{cycle.pid}</span>}
          {/* a fetch fault has no instruction yet: its code page is not in memory */}
          <span className="truncate text-fg">{cycle.stages.MEM.text || `pc ${shortHex(x.type === 'fetch' ? x.vaddr : cycle.stages.MEM.pc ?? 0)}`}</span>
          <span className="shrink-0">· {KIND[x.type]}</span>
        </span>
      )}
    </span>
  )
  const when = cycle && (
    <span className="num text-2xs whitespace-nowrap text-fg-2">
      cycle {cycle.cycle.toLocaleString()}{latest !== undefined && latest !== cycle.cycle && ` · ${(latest - cycle.cycle).toLocaleString()} ago`}
    </span>
  )

  return (
    <Section title={title} actions={when} className="shrink-0" bodyClassName="overflow-x-auto">
      {!x ? (
        <p className="flex h-[72px] items-center px-3 text-xs text-fg-2">
          Step the program: every instruction fetch, load and store is translated when its instruction reaches MEM.
        </p>
      ) : (
        <div className="flex h-[72px] min-w-[540px] items-stretch gap-0.5 p-2">
          <Box label="Virtual" value={hex(x.vaddr)} fit title={regionOf(cycle!.pid, x.vpn) && `in the ${regionOf(cycle!.pid, x.vpn)} region`}>
            <Field tone="blue" name="VPN">{shortHex(x.vpn)}</Field>
            <Field tone="slate" name="offset">{offset}</Field>
          </Box>
          <Arrow />
          <Box label="TLB" sub={tlbSub(x, tlbEntries)}>
            {x.tlb === 'hit' ? <Outcome tone="green">Hit</Outcome>
              : x.tlb === 'miss' || (x.fault && tlbEntries) ? <Outcome tone="amber">Miss</Outcome> : <Outcome tone="slate">None</Outcome>}
            {x.slot !== undefined && <span className="num truncate text-xs text-fg-2">slot {x.slot}</span>}
          </Box>
          <Arrow />
          {x.fault ? <Fault x={x} multi={multi} /> : (
            <Box label="Page table" dim={x.tlb === 'hit'}
                 sub={x.tlb === 'hit' ? 'not read' : x.tlb === 'miss' ? `walked, +${x.cycles} cycles` : 'read on every access'}>
              <span className="num truncate text-xs text-fg">→ frame {x.frame}</span>
            </Box>
          )}
          <Arrow />
          <Box label="Physical" value={shortHex(x.paddr)} fit>
            <Field tone="purple" name="frame">{x.frame}</Field>
            <Field tone="slate" name="offset">{offset}</Field>
          </Box>
        </div>
      )}
    </Section>
  )
}

function tlbSub(x: Translation, entries: number) {
  if (!entries) return 'disabled'
  if (x.fault) return 'page not in memory'
  return x.tlb === 'hit' ? 'no walk needed' : 'walk the page table'
}

function Fault({ x, multi }: { x: Translation; multi: boolean }) {
  const ev = x.evicted
  // what was evicted first: the cost is in the tooltip too
  const sub = `${ev ? `evicted ${multi ? `P${ev.pid} ` : ''}${shortHex(ev.vpn)}, ${ev.dirty ? 'dirty' : 'clean'}` : 'free frame'} · +${x.cycles.toLocaleString()} cycles`
  return (
    <Box label="Page fault" tone="red" sub={sub} grow
         title={`The page was not in memory: the kernel loaded it into frame ${x.frame}${ev ? `, evicting VPN ${shortHex(ev.vpn)}${ev.dirty ? ' (dirty: written back first)' : ' (clean)'}` : ''}, in ${x.cycles.toLocaleString()} cycles. The instruction then restarts.`}>
      <Outcome tone="red">Not present</Outcome>
      <span className="num truncate text-xs text-fg">→ frame {x.frame}</span>
    </Box>
  )
}

// A step of the flow: a small label (with a value at its right), the result, and a caption.
function Box({ label, value, sub, tone, dim, grow, fit, title, children }:
  { label: string; value?: string; sub?: string; tone?: Tone; dim?: boolean; grow?: boolean; fit?: boolean; title?: string; children: ReactNode }) {
  return (
    <div title={title || sub}
         className={cn('flex min-w-0 basis-0 flex-col justify-between rounded border bg-elevated px-2 py-1', grow ? 'flex-[1.7]' : 'flex-1', fit && 'min-w-max',
           tone ? TONE[tone].border : 'border-line', dim && 'opacity-60')}>
      <div className="flex items-baseline gap-1.5">
        <span className={cn('text-[10px] font-medium tracking-wide uppercase', tone ? TONE[tone].text : 'text-fg-2')}>{label}</span>
        {value && <span className="num ml-auto truncate text-[10px] text-fg-2">{value}</span>}
      </div>
      <div className="flex min-w-0 items-end gap-1">{children}</div>
      {sub !== undefined && <div className="num truncate text-[10px] leading-4 text-fg-2">{sub}</div>}
    </div>
  )
}

// One field of an address: the value in a tinted chip over its name.
function Field({ tone, name, children }: { tone: Tone; name: string; children: ReactNode }) {
  return (
    <span className="flex shrink-0 flex-col items-start">
      <span className={cn('num rounded-[3px] px-1.5 text-xs leading-5 font-medium', TONE[tone].soft, tone === 'slate' ? 'text-fg' : TONE[tone].text)}>{children}</span>
      <span className="px-0.5 text-[10px] leading-3 text-fg-2">{name}</span>
    </span>
  )
}

function Outcome({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={cn('shrink-0 rounded-[3px] px-1.5 text-xs leading-5 font-semibold', TONE[tone].soft, TONE[tone].text)}>{children}</span>
}

function Arrow() {
  return <ChevronRight className="size-3.5 shrink-0 self-center text-fg-3" aria-hidden />
}
