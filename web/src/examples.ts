// Example programs, read from ../examples at build time. Shared by the simulator (its "Open example" menu
// and ?example=<id> links) and the website's example gallery.
import type { Options } from './sim/types'

const files = import.meta.glob('../../examples/*.asm', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const processFiles = import.meta.glob('../../examples/processes/*.asm', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

export type Topic = 'Pipeline hazards' | 'Branch prediction' | 'Caches' | 'Virtual memory' | 'Syscalls & heap' | 'Multi-process'
export const TOPICS: Topic[] = ['Pipeline hazards', 'Branch prediction', 'Caches', 'Virtual memory', 'Syscalls & heap', 'Multi-process']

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
const ORDER = ['hazards', 'loop', 'fibonacci', 'bubblesort', 'branches', 'cache', 'factorial', 'syscalls', 'paging']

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

// Several programs running as processes, one per editor tab in the simulator (?example=processes).
export const PROCESS_EXAMPLE = {
  id: 'processes',
  title: 'Two processes',
  summary: 'Two programs at the same virtual addresses, each with its own pages, scheduled round-robin every 50 instructions.',
  topics: ['Multi-process', 'Virtual memory'] as Topic[],
  command: 'rvsim examples/processes/counter.asm examples/processes/summer.asm --vm --frames 4 --quantum 50',
  files: Object.entries(processFiles).map(([path, source]) => ({ name: `${fileId(path)}.asm`, source })),
  options: { virtualMemory: true, frames: 4, quantum: 50 } as Partial<Options>,
}

/** Command-line flags equivalent to an example's recommended options (for display). */
export function optionFlags(o: Partial<Options> | undefined): string[] {
  if (!o) return []
  const f: string[] = []
  if (o.model === 'single-cycle') f.push('--single-cycle')
  if (o.forwarding === false) f.push('--no-forwarding')
  if (o.predictor) f.push(`--predictor ${o.predictor}`)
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
