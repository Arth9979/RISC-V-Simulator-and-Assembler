// Example programs, read from ../examples at build time. Shared by the simulator (its "Open example" menu
// and ?example=<id> links) and the website's example gallery.
import type { Options } from './sim/types'

const files = import.meta.glob('../../examples/*.asm', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const processFiles = import.meta.glob('../../examples/processes/*.asm', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

export type Topic = 'Pipeline hazards' | 'Branch prediction' | 'Caches' | 'Virtual memory' | 'Syscalls & heap' | 'Machine mode' | 'Multi-process' | 'Scheduling'
export const TOPICS: Topic[] = ['Pipeline hazards', 'Branch prediction', 'Caches', 'Virtual memory', 'Syscalls & heap', 'Machine mode', 'Multi-process', 'Scheduling']

interface Meta {
  title: string
  summary: string                 // what architectural behaviour it shows, one line
  topics: Topic[]
  options?: Partial<Options>      // recommended configuration, applied on top of the defaults
}

const META: Record<string, Meta> = {
  hazards: {
    title: 'Pipeline hazards',
    summary: 'Every hazard once: EX/MEM and MEM/WB forwarding, a load-use stall, a forwarded store and a mispredicted branch.',
    topics: ['Pipeline hazards', 'Branch prediction'],
  },
  loop: {
    title: 'Load-use loop',
    summary: 'Five instructions in a loop: a load-use stall, forwarded operands and store data, and a loop branch.',
    topics: ['Pipeline hazards', 'Branch prediction'],
  },
  fibonacci: {
    title: 'Fibonacci',
    summary: 'A tight loop with back-to-back dependences that forwarding hides completely; CPI close to 1.',
    topics: ['Pipeline hazards'],
  },
  bubblesort: {
    title: 'Bubble sort',
    summary: 'Nested loops over an array in .data: load-use stalls, data-dependent branches and stores.',
    topics: ['Pipeline hazards', 'Branch prediction'],
  },
  branches: {
    title: 'Branch prediction',
    summary: 'Nested loops where a 2-bit counter mispredicts the inner exit once per pass and a 1-bit predictor twice.',
    topics: ['Branch prediction'],
    options: { predictor: '2bit' },
  },
  predictors: {
    title: 'Gshare and the return-address stack',
    summary: 'An alternating branch a 2-bit counter gets wrong half the time, and a function called from two places, so the BTB always mispredicts its return.',
    topics: ['Branch prediction'],
    options: { predictor: 'gshare', rasEntries: 8 },
  },
  'machine-mode': {
    title: 'Machine mode',
    summary: 'The program owns the machine: it installs a trap handler, starts the timer, drops to user mode with mret and serves the user code’s ecalls itself.',
    topics: ['Machine mode'],
    options: { bare: true },
  },
  cache: {
    title: 'Cache locality',
    summary: 'A matrix summed by rows (1 miss per 4 loads) and by columns (every load misses) through a 256-byte direct-mapped cache.',
    topics: ['Caches'],
    options: { icache: true, icacheSize: 256, icacheBlock: 16, icacheWays: 2, dcache: true, dcacheSize: 256, dcacheBlock: 16, dcacheWays: 1 },
  },
  factorial: {
    title: 'Recursive factorial',
    summary: 'Calls and returns through ra, a stack frame per call, and mul in the M extension.',
    topics: ['Pipeline hazards'],
  },
  syscalls: {
    title: 'System calls and sbrk',
    summary: 'print_string, print_int and sbrk: grows the heap by 400 bytes and fills it through demand paging.',
    topics: ['Syscalls & heap', 'Virtual memory'],
    options: { virtualMemory: true, frames: 4, pageSize: 256, policy: 'lru' },
  },
  paging: {
    title: 'Page thrashing',
    summary: 'An 8-page sweep with 4 frames: LRU and FIFO fault on every page, Optimal keeps some resident.',
    topics: ['Virtual memory'],
    options: { virtualMemory: true, frames: 4, pageSize: 256, policy: 'lru' },
  },
}
const ORDER = ['hazards', 'loop', 'fibonacci', 'bubblesort', 'branches', 'predictors', 'cache', 'factorial', 'syscalls', 'machine-mode', 'paging']

export interface Example extends Meta {
  id: string
  source: string
}

const fileId = (path: string) => path.split('/').pop()!.replace(/\.asm$/, '')

export const EXAMPLES: Example[] = Object.entries(files)
  .map(([path, source]) => {
    const id = fileId(path)
    return { id, source, ...(META[id] ?? { title: id, summary: '', topics: [] }) }
  })
  .sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99))

// Several programs running as processes, one per editor tab in the simulator (?example=<id>).
export interface ProcessExample {
  id: string
  title: string
  summary: string
  topics: Topic[]
  command: string                 // the same run on the command line
  flags: string                   // its notable options, for a tag
  files: { name: string; source: string }[]
  options: Partial<Options>
}
const processFile = (id: string) => ({ name: `${id}.asm`, source: processFiles[`../../examples/processes/${id}.asm`] ?? '' })

export const PROCESS_EXAMPLES: ProcessExample[] = [
  {
    id: 'processes',
    title: 'Two processes',
    summary: 'Two programs at the same virtual addresses, each with its own pages, scheduled round-robin every 50 instructions.',
    topics: ['Multi-process', 'Virtual memory'],
    command: 'rvsim examples/processes/counter.asm examples/processes/summer.asm --vm --frames 4 --quantum 50',
    flags: '--quantum 50',
    files: ['counter', 'summer'].map(processFile),
    options: { virtualMemory: true, frames: 4, quantum: 50 },
  },
  {
    id: 'scheduling',
    title: 'Interactive vs CPU-bound',
    summary: 'A process that prints a line and sleeps, next to one that never stops computing. Switch the scheduler and compare how long the interactive one waits.',
    topics: ['Multi-process', 'Scheduling'],
    command: 'rvsim examples/processes/cruncher.asm examples/processes/interactive.asm --sched cfs',
    flags: '--sched cfs',
    files: ['cruncher', 'interactive'].map(processFile),
    options: { scheduler: 'cfs' },
  },
]
export const PROCESS_EXAMPLE = PROCESS_EXAMPLES[0]
export const processExample = (id: string) => PROCESS_EXAMPLES.find((x) => x.id === id)

/** Command-line flags equivalent to an example's recommended options (for display). */
export function optionFlags(o: Partial<Options> | undefined): string[] {
  if (!o) return []
  const f: string[] = []
  if (o.model === 'single-cycle') f.push('--single-cycle')
  if (o.forwarding === false) f.push('--no-forwarding')
  if (o.bare) f.push('--bare')
  if (o.predictor) f.push(`--predictor ${o.predictor}`)
  if (o.historyBits) f.push(`--history ${o.historyBits}`)
  if (o.rasEntries) f.push(`--ras ${o.rasEntries}`)
  if (o.icache) f.push(`--icache ${o.icacheSize}:${o.icacheBlock}:${o.icacheWays}`)
  if (o.dcache) f.push(`--dcache ${o.dcacheSize}:${o.dcacheBlock}:${o.dcacheWays}`)
  if (o.virtualMemory) {
    f.push('--vm')
    if (o.frames) f.push(`--frames ${o.frames}`)
    if (o.pageSize) f.push(`--page-size ${o.pageSize}`)
    if (o.policy) f.push(`--policy ${o.policy}`)
  }
  return f
}
