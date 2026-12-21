// Shapes of the JSON produced by the simulator core (src/report.cpp, src/wasm/bindings.cpp).

export type Status = 'running' | 'finished' | 'breakpoint' | 'cycle-limit'
export type StageName = 'IF' | 'ID' | 'EX' | 'MEM' | 'WB'
export const STAGES: StageName[] = ['IF', 'ID', 'EX', 'MEM', 'WB']

export type Scheduler = 'rr' | 'fcfs' | 'priority' | 'cfs' | 'mlfq' | 'eevdf'

export type Predictor = 'static' | '1bit' | '2bit' | 'gshare'

export interface Options {
  model: 'pipelined' | 'single-cycle'
  forwarding: boolean
  predictor: Predictor
  btbEntries: number
  historyBits: number      // gshare: global history length; 2^historyBits counters
  rasEntries: number       // return-address stack depth, 0 = off
  virtualMemory: boolean
  bare: boolean            // machine mode: the program owns the machine and handles its own traps
  pageSize: number
  frames: number
  tlbEntries: number
  policy: 'fifo' | 'lru' | 'clock' | 'opt'
  tlbPolicy: 'fifo' | 'lru'
  tlbFlush: boolean
  faultCycles: number
  writebackCycles: number
  walkCycles: number
  switchCycles: number
  quantum: number
  scheduler: Scheduler
  stackBytes: number
  heapMaxBytes: number
  maxCycles: number
  icache: boolean
  dcache: boolean
  icacheSize: number
  icacheBlock: number
  icacheWays: number
  dcacheSize: number
  dcacheBlock: number
  dcacheWays: number
  cachePolicy: 'lru' | 'fifo'
  writePolicy: 'write-back' | 'write-through'
  memoryCycles: number
}

export const DEFAULT_OPTIONS: Options = {
  model: 'pipelined',
  forwarding: true,
  predictor: '2bit',
  btbEntries: 16,
  historyBits: 8,
  rasEntries: 0,
  virtualMemory: false,
  bare: false,
  pageSize: 256,
  frames: 16,
  tlbEntries: 4,
  policy: 'lru',
  tlbPolicy: 'lru',
  tlbFlush: false,
  faultCycles: 200,
  writebackCycles: 100,
  walkCycles: 10,
  switchCycles: 50,
  quantum: 100,
  scheduler: 'rr',
  stackBytes: 8192,
  heapMaxBytes: 262144,
  maxCycles: 10000000,
  icache: false,
  dcache: false,
  icacheSize: 1024,
  icacheBlock: 16,
  icacheWays: 2,
  dcacheSize: 1024,
  dcacheBlock: 16,
  dcacheWays: 2,
  cachePolicy: 'lru',
  writePolicy: 'write-back',
  memoryCycles: 20,
}

export interface Diagnostic {
  file?: string
  line: number
  message: string
}

export interface ListingEntry {
  pc: number
  word: number
  text: string
  line?: number
  source?: string
}

export interface Listing {
  text: ListingEntry[]
  symbols: Record<string, number>
  dataBytes: number
}

export interface Slot {
  valid: boolean
  pc?: number
  seq?: number
  word?: number
  text?: string
  trap?: string
  mispredicted?: boolean
}

export interface Forward {
  to: StageName
  reg: number
  from: StageName
  value: number
}

export type EventKind = 'page-fault' | 'eviction' | 'syscall' | 'context-switch' | 'kill' | 'exit' | 'breakpoint' | 'sleep' | 'wake' | 'idle' | 'level'

export interface SimEvent {
  cycle: number
  pid: number
  kind: EventKind
  text: string
  addr?: number
}

export interface MemAccess {
  write: boolean
  addr: number
  size: number
  value: number
}

export interface PredictorUpdate {
  index: number                  // BTB entry
  pc: number
  hit: boolean
  taken: boolean
  mispredicted: boolean
  branch: boolean                // conditional branch (else a jump)
  return?: boolean               // a return; then fromRas says whether the stack predicted it
  fromRas?: boolean
  pht?: number                   // gshare: the counter used and trained
  history?: number               // gshare: the history that indexed it
  counterBefore?: number         // the direction counter trained, before (absent: a new BTB entry) and after
  counterAfter?: number          // (both absent: a jump, or no counters)
}

// ---- the pipelined datapath during one cycle (src/report.cpp writeDatapath)
export interface ControlSignals {
  regWrite: boolean
  memRead: boolean
  memWrite: boolean
  branch: boolean
  jump: boolean
  srcA: 'rs1' | 'pc' | 'zero'
  srcB: 'rs2' | 'imm'
  result: 'alu' | 'mem' | 'pc+4'
  aluOp: string             // '' when the ALU is not used
}

export type ForwardSelect = 0 | 1 | 2   // 0: the pipeline register's value, 1: EX/MEM, 2: MEM/WB

export interface Datapath {
  pcSrc: 'pc+4' | 'btb' | 'ex' | 'hold' | 'trap'
  nextPc: number
  hazard: { stall: boolean; flush: boolean; trap: boolean }
  if?: { pc: number; pcPlus4: number; predicted: number; btbHit: boolean; fromRas?: boolean; instr?: number }
  id?: { pc: number; instr: number; rd: number; rs1: number; rs2: number; imm: number; rs1Value?: number; rs2Value?: number; control: ControlSignals }
  ex?: {
    pc: number; pcPlus4: number; rd: number; rs1: number; rs2: number; imm: number
    rs1Read: number; rs2Read: number; forwardA: ForwardSelect; forwardB: ForwardSelect
    rs1Value: number; rs2Value: number; srcA: number; srcB: number; aluResult: number
    branchTarget: number; nextPc: number; predicted: number; taken: boolean; mispredicted: boolean
    control: ControlSignals
  }
  mem?: {
    pc: number; rd: number; pcPlus4: number; aluResult: number; rs2Read: number; forwardStore: boolean; writeData: number
    readData?: number; loaded?: number; addr?: number; size?: number; trap?: boolean; control: ControlSignals
  }
  wb?: { pc: number; rd: number; result: number; regWrite: boolean; resultSrc: 'alu' | 'mem' | 'pc+4' | 'csr' }
}

// ---- caches (src/cache.hpp)
export interface CacheAccess {
  addr: number             // physical
  vaddr: number            // the program's address
  write: boolean
  hit: boolean
  set: number
  way: number
  tag: number
  offset: number
  cycles: number
  allocated?: boolean
  evicted?: boolean
  evictedAddr?: number
  writeback?: boolean
}

export interface CacheStats {
  accesses: number; reads: number; writes: number; hits: number; misses: number
  evictions: number; writebacks: number; memoryWrites: number; stallCycles: number
}

export interface CacheView {
  size: number; block: number; ways: number; sets: number
  replacement: 'lru' | 'fifo'; write: 'write-back' | 'write-through'
  offsetBits: number; indexBits: number
  stats: CacheStats
  lines: [valid: boolean, dirty: boolean, tag: number, lastUse: number, loaded: number][]   // set-major
}

export interface CacheDetail {
  memoryCycles: number
  icache: CacheView | null
  dcache: CacheView | null
}

export interface Cycle {
  cycle: number
  pid: number
  pc: number
  stages: Record<StageName, Slot>
  stalled: boolean
  flushed: boolean
  breakpoint?: boolean
  forwards: Forward[]
  mem?: MemAccess
  bp?: PredictorUpdate
  events: SimEvent[]
  datapath?: Datapath        // pipelined CPU only
  cache?: { i?: CacheAccess; d?: CacheAccess }
  xlate?: { fetch?: Translation; data?: Translation }  // virtual memory: the MEM instruction's translations
}

/** One address translation (src/vmm.hpp, Translation); a fault: the kernel loaded the page and the instruction restarts. */
export interface Translation {
  type: 'read' | 'write' | 'fetch'
  vaddr: number
  vpn: number
  tlb?: 'hit' | 'miss' | 'none'      // absent on a fault
  slot?: number                      // the TLB entry hit or filled
  frame: number
  paddr: number
  cycles: number                     // the page-table walk, or the fault service
  fault?: boolean
  evicted?: { pid: number; vpn: number; dirty: boolean }
}

export interface StepResult {
  status: Status
  cycle: number
  cycles: Cycle[]     // the most recent cycles stepped (none once the program has ended)
  truncated: boolean  // older cycles of this call were dropped: the list does not continue the history
}

export interface Stats {
  cycles: number
  instructions: number
  cpi: number
  alu: number
  mulDiv: number
  loads: number
  stores: number
  branches: number
  branchesTaken: number
  jumps: number
  system: number
  dataHazards: number
  dataStallCycles: number
  loadUseStalls: number
  rawStalls: number
  forwardExMem: number
  forwardMemWbEx: number
  forwardMemWbMem: number
  mispredictions: number
  controlStallCycles: number
  returns: number                // jalr through ra / t0 that is not also a call
  returnMispredictions: number
  vmStallCycles: number
  cacheStallCycles: number
  traps: number
  contextSwitches: number
  idleCycles: number
}

/** Scheduling state and timing of a process; times are cycles since the start. */
export interface SchedInfo {
  nice: number
  weight: number
  vruntime: number               // CFS virtual runtime, in nice-0 instructions
  runCycles: number
  waitCycles: number             // ready but not running
  sleepCycles: number
  firstRun: number               // -1 until it first gets the CPU
  end: number                    // -1 while alive
  wakeAt?: number                // while sleeping
  level?: number                 // MLFQ: queue, 0 = top
  used?: number                  // MLFQ: instructions used of this queue's allotment
  deadline?: number              // EEVDF: virtual deadline, in vruntime units
  lag?: number                   // EEVDF: average vruntime - its vruntime; eligible when >= 0
}

export interface ProcessState {
  pid: number
  name: string
  state: 'ready' | 'running' | 'sleeping' | 'terminated'
  sched: SchedInfo
  reason?: string
  exitCode?: number
  pc: number
  instructions: number
  console: string
  registers: number[]
  memory: { base: number; words: number[] }[]
  vm?: { pageFaults: number; tlbHits: number; tlbMisses: number; evictions: number; writebacks: number }
}

export interface VmStats {
  accesses: number
  pageFaults: number
  faultsNonresident: number
  faultsInvalid: number
  faultsProtection: number
  tlbHits: number
  tlbMisses: number
  evictions: number
  writebacks: number
  pageLoads: number
  zeroFills: number
  extraCycles: number
  contextSwitches: number
}

export interface MachineState {
  status: Status
  config: Record<string, string | number | boolean>
  stats: Stats
  readyQueue: number[]            // ready pids in arrival order; the running process is not in it
  processes: ProcessState[]
  vm?: VmStats
  caches?: { icache?: { stats: CacheStats }; dcache?: { stats: CacheStats } }
}

export interface PredictorState {
  kind: Predictor
  entries: { valid: boolean; pc: number; target: number; counter: number }[]
  historyBits?: number           // gshare
  history?: number               // gshare: speculative global history, newest outcome in bit 0
  pht?: number[]                 // gshare: 2-bit counters
  rasEntries: number
  ras: number[]                  // return addresses, top first
}

export interface Frame {
  allocated: boolean
  pid?: number
  vpn?: number
  loadSeq?: number
  lastUse?: number
  dirty?: boolean
  referenced?: boolean
}

export interface TlbEntry {
  valid: boolean
  pid?: number
  vpn?: number
  frame?: number
  stamp?: number
  loadSeq?: number
}

export interface Region {
  name: 'code' | 'data' | 'heap' | 'stack' | string
  start: number
  end: number
  read: boolean
  write: boolean
  exec: boolean
}

export interface PageEntry {
  vpn: number
  present: boolean
  frame: number
  read: boolean
  write: boolean
  exec: boolean
  dirty: boolean
  referenced: boolean
}

export interface VmProcess {
  pid: number
  name: string
  heapStart: number
  heapBreak: number
  regions: Region[]
  pages: PageEntry[]
}

export interface VmDetail {
  pageSize: number
  policy: string
  clockHand: number
  frames: Frame[]
  tlb: TlbEntry[]
  processes: VmProcess[]
}

// Everything the panels show after a step, fetched in one round trip.
export interface Snapshot {
  state: MachineState
  predictor: PredictorState
  vm: VmDetail | null
  cache: CacheDetail | null
  events: { total: number; events: SimEvent[] }
}
