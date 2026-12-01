// One colour per meaning, used by every view:
//   blue    fetch (IF), reads, active
//   green   decode (ID), hits, writes, taken / correct
//   amber   execute (EX), stalls, dirty pages, warnings
//   purple  memory (MEM), forwarding
//   teal    write back (WB)
//   red     flushes, mispredictions, page faults, traps, kills
import type { EventKind, StageName } from '../sim/types'

export type Tone = 'blue' | 'green' | 'amber' | 'purple' | 'teal' | 'red' | 'slate'

export const TONE: Record<Tone, { pill: string; soft: string; border: string; text: string; dot: string; bar: string }> = {
  blue: { pill: 'bg-blue-50 text-blue-700 ring-blue-200', soft: 'bg-blue-50', border: 'border-blue-200', text: 'text-blue-700', dot: 'bg-blue-500', bar: 'bg-blue-500' },
  green: { pill: 'bg-green-50 text-green-700 ring-green-200', soft: 'bg-green-50', border: 'border-green-200', text: 'text-green-700', dot: 'bg-green-500', bar: 'bg-green-500' },
  amber: { pill: 'bg-amber-50 text-amber-700 ring-amber-200', soft: 'bg-amber-50', border: 'border-amber-200', text: 'text-amber-700', dot: 'bg-amber-500', bar: 'bg-amber-500' },
  purple: { pill: 'bg-purple-50 text-purple-700 ring-purple-200', soft: 'bg-purple-50', border: 'border-purple-200', text: 'text-purple-700', dot: 'bg-purple-500', bar: 'bg-purple-500' },
  teal: { pill: 'bg-teal-50 text-teal-700 ring-teal-200', soft: 'bg-teal-50', border: 'border-teal-200', text: 'text-teal-700', dot: 'bg-teal-500', bar: 'bg-teal-500' },
  red: { pill: 'bg-red-50 text-red-700 ring-red-200', soft: 'bg-red-50', border: 'border-red-200', text: 'text-red-700', dot: 'bg-red-500', bar: 'bg-red-500' },
  slate: { pill: 'bg-slate-100 text-slate-600 ring-slate-200', soft: 'bg-slate-50', border: 'border-slate-200', text: 'text-slate-600', dot: 'bg-slate-400', bar: 'bg-slate-400' },
}

export const STAGE_TONE: Record<StageName, Tone> = { IF: 'blue', ID: 'green', EX: 'amber', MEM: 'purple', WB: 'teal' }

export const EVENT_TONE: Record<EventKind, Tone> = {
  'page-fault': 'red',
  eviction: 'amber',
  syscall: 'blue',
  'context-switch': 'purple',
  kill: 'red',
  exit: 'green',
  breakpoint: 'amber',
}

export const EVENT_LABEL: Record<EventKind, string> = {
  'page-fault': 'Page fault',
  eviction: 'Eviction',
  syscall: 'Syscall',
  'context-switch': 'Context switch',
  kill: 'Kill',
  exit: 'Exit',
  breakpoint: 'Breakpoint',
}

// Per-process colours (pid 1, 2, ...).
export const PID_TONE: Tone[] = ['blue', 'purple', 'teal', 'amber', 'green', 'red']
export const pidTone = (pid: number): Tone => PID_TONE[(pid - 1) % PID_TONE.length]
