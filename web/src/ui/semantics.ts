// One colour per meaning, used by every view (values per theme live in index.css):
//   blue    fetch (IF), reads, active
//   green   decode (ID), hits, writes, taken / correct
//   amber   EX in pipeline and stage contexts; elsewhere warnings, dirty pages/blocks and evictions.
//           Rule: amber never means two things in the same view or legend.
//   purple  memory (MEM)
//   pink    forwarding (bypass paths)
//   teal    write back (WB)
//   red     flushes, mispredictions, page faults, traps, kills
// Stalls have no colour: they are neutral diagonal hatching (.hatch-stall in CSS, #dp-stall in the datapath SVG)
// with neutral text, so a stall can never be mistaken for an instruction in EX.
import type { EventKind, StageName } from '../sim/types'

export type Tone = 'blue' | 'green' | 'amber' | 'purple' | 'pink' | 'teal' | 'red' | 'slate'

// Full class strings (Tailwind only generates classes it can see written out).
export const TONE: Record<Tone, { pill: string; soft: string; text: string; bar: string; border: string; top: string }> = {
  blue: { pill: 'bg-tblue-bg text-tblue ring-tblue/25', soft: 'bg-tblue-bg', text: 'text-tblue', bar: 'bg-tblue', border: 'border-tblue/40', top: 'before:bg-tblue' },
  green: { pill: 'bg-tgreen-bg text-tgreen ring-tgreen/25', soft: 'bg-tgreen-bg', text: 'text-tgreen', bar: 'bg-tgreen', border: 'border-tgreen/40', top: 'before:bg-tgreen' },
  amber: { pill: 'bg-tamber-bg text-tamber ring-tamber/25', soft: 'bg-tamber-bg', text: 'text-tamber', bar: 'bg-tamber', border: 'border-tamber/40', top: 'before:bg-tamber' },
  purple: { pill: 'bg-tpurple-bg text-tpurple ring-tpurple/25', soft: 'bg-tpurple-bg', text: 'text-tpurple', bar: 'bg-tpurple', border: 'border-tpurple/40', top: 'before:bg-tpurple' },
  pink: { pill: 'bg-tpink-bg text-tpink ring-tpink/25', soft: 'bg-tpink-bg', text: 'text-tpink', bar: 'bg-tpink', border: 'border-tpink/40', top: 'before:bg-tpink' },
  teal: { pill: 'bg-tteal-bg text-tteal ring-tteal/25', soft: 'bg-tteal-bg', text: 'text-tteal', bar: 'bg-tteal', border: 'border-tteal/40', top: 'before:bg-tteal' },
  red: { pill: 'bg-tred-bg text-tred ring-tred/25', soft: 'bg-tred-bg', text: 'text-tred', bar: 'bg-tred', border: 'border-tred/40', top: 'before:bg-tred' },
  slate: { pill: 'bg-tslate-bg text-fg-2 ring-line', soft: 'bg-tslate-bg', text: 'text-fg-2', bar: 'bg-fg-3', border: 'border-line', top: 'before:bg-fg-3' },
}

// KPIs are neutral unless a threshold says otherwise: a hit rate under 70% is a warning, under 50% bad.
export const rateTone = (hits: number, total: number): Tone | undefined =>
  !total ? undefined : hits / total < 0.5 ? 'red' : hits / total < 0.7 ? 'amber' : undefined

export const STAGE_TONE: Record<StageName, Tone> = { IF: 'blue', ID: 'green', EX: 'amber', MEM: 'purple', WB: 'teal' }

export const EVENT_TONE: Record<EventKind, Tone> = {
  'page-fault': 'red',
  eviction: 'amber',
  syscall: 'blue',
  'context-switch': 'purple',
  kill: 'red',
  exit: 'green',
  breakpoint: 'amber',
  sleep: 'teal',
  wake: 'teal',
  idle: 'slate',
  level: 'amber',
}

export const EVENT_LABEL: Record<EventKind, string> = {
  'page-fault': 'Page fault',
  eviction: 'Eviction',
  syscall: 'Syscall',
  'context-switch': 'Context switch',
  kill: 'Kill',
  exit: 'Exit',
  breakpoint: 'Breakpoint',
  sleep: 'Sleep',
  wake: 'Wake',
  idle: 'Idle',
  level: 'Queue',
}

// data is teal, not amber: the views that show regions also mark dirty pages in amber
export const REGION_TONE: Record<string, Tone> = { code: 'blue', data: 'teal', heap: 'purple', stack: 'green' }

// Per-process colours (pid 1, 2, ...).
export const PID_TONE: Tone[] = ['blue', 'purple', 'teal', 'amber', 'green', 'red']
export const pidTone = (pid: number): Tone => PID_TONE[(pid - 1) % PID_TONE.length]
