// What every wire and block of the schematic carries in one cycle, from the simulator's datapath report.
import type { ControlSignals, Cycle, Datapath, StageName } from '../sim/types'
import { ABI } from '../format'

export type Emphasis = 'forward' | 'stall' | 'flush'

export interface WireState {
  active: boolean
  value?: number
  text?: string            // shown instead of a number (control signals)
  emphasis?: Emphasis
}

export interface BlockState {
  active: boolean
  select?: number          // multiplexers: the chosen input
  op?: string              // ALU operation
  rows: [string, string][] // inspector contents
  inner?: { text: string; color?: string; pill?: boolean }[]   // live values drawn inside the block
}

export interface StageHeader {
  text?: string
  pc?: number
  state: 'busy' | 'bubble' | 'stalled' | 'flushed' | 'trap'
  trap?: string
}

export interface Frame {
  wires: Record<string, WireState>
  blocks: Record<string, BlockState>
  pillars: Record<string, { rows: [string, string][]; hold?: boolean; flush?: boolean; bubble?: boolean }>
  headers: Record<StageName, StageHeader>
}

const hex = (v: number) => '0x' + (v >>> 0).toString(16).padStart(8, '0')
const short = (v: number) => '0x' + (v >>> 0).toString(16)
const reg = (r: number) => `x${r} (${ABI[r]})`
const yes = (b: boolean) => (b ? '1' : '0')

function controlRows(c: ControlSignals): [string, string][] {
  return [
    ['RegWrite', yes(c.regWrite)], ['MemRead', yes(c.memRead)], ['MemWrite', yes(c.memWrite)], ['Branch', yes(c.branch)],
    ['Jump', yes(c.jump)], ['ALUSrcA', c.srcA], ['ALUSrcB', c.srcB], ['ResultSrc', c.result], ['ALU op', c.aluOp || '–'],
  ]
}

const SRC_A = { rs1: 0, pc: 1, zero: 2 } as const
const SRC_B = { rs2: 0, imm: 1 } as const
const RESULT = { 'pc+4': 0, alu: 1, mem: 2 } as const
const PC_SRC = { 'pc+4': 0, btb: 1, ex: 2 } as const

export function frameOf(c: Cycle | null): Frame {
  const d: Datapath | undefined = c?.datapath
  const wires: Record<string, WireState> = {}
  const blocks: Record<string, BlockState> = {}
  const set = (id: string, active: boolean, value?: number, extra: Partial<WireState> = {}) => { wires[id] = { active, value, ...extra } }
  const block = (id: string, active: boolean, rows: [string, string][] = [], extra: Partial<BlockState> = {}) => { blocks[id] = { active, rows, ...extra } }

  const headers = {} as Record<StageName, StageHeader>
  for (const st of ['IF', 'ID', 'EX', 'MEM', 'WB'] as StageName[]) {
    const s = c?.stages[st]
    const squashed = !!c?.flushed && (st === 'IF' || st === 'ID') && !!s?.valid
    headers[st] = !s?.valid ? { state: 'bubble' }
      : { text: s.text ?? s.trap, pc: s.pc, trap: s.trap,
          state: squashed ? 'flushed' : c?.stalled && st === 'ID' ? 'stalled' : st === 'MEM' && d?.hazard.trap ? 'trap' : 'busy' }
  }
  const pillars: Frame['pillars'] = {}
  if (!d) return { wires, blocks, pillars, headers }
  const cachePill = (a: NonNullable<Cycle['cache']>['i'], name: string) =>
    a ? [{ text: a.hit ? `${name} hit` : `${name} miss +${a.cycles}`, color: a.hit ? 'var(--tone-green)' : 'var(--tone-red)', pill: true }] : []

  // ---------------------------------------------------------------- IF
  const f = d.if
  const pcSel = d.pcSrc in PC_SRC ? PC_SRC[d.pcSrc as keyof typeof PC_SRC] : undefined
  for (const id of ['pc', 'pcImem', 'pcAdd', 'pcBtb']) set(id, !!f, f?.pc)
  set('four', !!f, 4)
  set('pc4', !!f, f?.pcPlus4)
  set('instr', !!f && f.instr !== undefined, f?.instr)
  set('pc4Loop', d.pcSrc === 'pc+4', f?.pcPlus4)
  set('btbTarget', d.pcSrc === 'btb', f?.predicted)
  set('exTarget', d.pcSrc === 'ex', d.ex?.nextPc, d.pcSrc === 'ex' ? { emphasis: 'flush' } : {})
  set('nextPc', pcSel !== undefined, d.nextPc)
  block('pcMux', pcSel !== undefined, [['Select', d.pcSrc === 'ex' ? 'EX target (misprediction)' : d.pcSrc === 'btb' ? 'BTB target' : d.pcSrc === 'pc+4' ? 'PC+4'
    : d.pcSrc === 'hold' ? 'none: PC holds' : 'none: trap'], ['Next PC', hex(d.nextPc)]], { select: pcSel })
  block('pc', !!f, [['Value', f ? hex(f.pc) : '–'], ['Write enable', d.hazard.stall ? '0 (stall)' : '1']],
    { inner: f ? [{ text: short(f.pc) }] : d.hazard.stall ? [{ text: 'hold', color: 'var(--text-primary)' }] : [] })
  block('pcAdd', !!f, f ? [['PC', hex(f.pc)], ['PC + 4', hex(f.pcPlus4)]] : [])
  block('imem', !!f, f ? [['Address', hex(f.pc)], ['Instruction', f.instr !== undefined ? hex(f.instr) : 'fault']] : [],
    { inner: f ? [{ text: `[${short(f.pc)}]` }, { text: f.instr !== undefined ? hex(f.instr) : 'fault', color: f.instr !== undefined ? 'var(--text-primary)' : 'var(--tone-red)' },
      ...cachePill(c?.cache?.i, 'I$')] : [] })
  block('btb', !!f, f ? [['Lookup', hex(f.pc)], ['BTB hit', f.btbHit ? 'yes' : 'no'],
    ...(f.fromRas ? [['From', 'return-address stack'] as [string, string]] : []), ['Predicted next PC', hex(f.predicted)]] : [])

  // ---------------------------------------------------------------- ID
  const i = d.id
  const idActive = !!i && !d.hazard.flush
  for (const id of ['idPc4', 'idPc', 'idInstr', 'opcode', 'immIn', 'rdId', 'rsId', 'hazardIn', 'ctrlId']) set(id, idActive)
  if (i) {
    wires.idPc4.value = i.pc + 4
    wires.idPc.value = i.pc
    wires.idInstr.value = i.instr
    wires.opcode.value = i.instr & 0x7f
    wires.rdId.value = i.rd
    wires.rdId.text = reg(i.rd)
    wires.rsId.text = `x${i.rs1}, x${i.rs2}`
    wires.ctrlId.text = i.control.aluOp || 'ctrl'
  }
  set('rs1Addr', idActive, i?.rs1, i ? { text: reg(i.rs1) } : {})
  set('rs2Addr', idActive, i?.rs2, i ? { text: reg(i.rs2) } : {})
  set('rd1', idActive && i?.rs1Value !== undefined, i?.rs1Value)
  set('rd2', idActive && i?.rs2Value !== undefined, i?.rs2Value)
  set('imm', idActive, i?.imm)
  set('stall', d.hazard.stall, undefined, { text: yes(d.hazard.stall), ...(d.hazard.stall ? { emphasis: 'stall' as const } : {}) })
  set('stallIfId', d.hazard.stall, undefined, d.hazard.stall ? { emphasis: 'stall' } : {})
  set('exHazard', !!d.ex, undefined, d.ex ? { text: `rd x${d.ex.rd}, MemRead ${yes(d.ex.control.memRead)}` } : {})
  block('control', !!i, i ? controlRows(i.control) : [])
  block('regfile', !!i || !!d.wb, [
    ...(i ? [['Read 1', `${reg(i.rs1)} = ${i.rs1Value !== undefined ? hex(i.rs1Value) : 'not read (stall)'}`], ['Read 2', `${reg(i.rs2)} = ${i.rs2Value !== undefined ? hex(i.rs2Value) : 'not read (stall)'}`]] as [string, string][] : []),
    ...(d.wb?.regWrite ? [['Write', `${reg(d.wb.rd)} ← ${hex(d.wb.result)}`]] as [string, string][] : [['Write', 'none']] as [string, string][]),
  ])
  blocks.regfile.inner = [
    ...(i && i.rs1Value !== undefined ? [{ text: `read x${i.rs1}, x${i.rs2}` }] : []),
    ...(d.wb?.regWrite && d.wb.rd !== 0 ? [{ text: `x${d.wb.rd} ← ${short(d.wb.result)}`, color: 'var(--tone-teal)', pill: true }] : []),
  ]
  block('immGen', !!i, i ? [['Instruction', hex(i.instr)], ['Immediate', `${hex(i.imm)} (${i.imm | 0})`]] : [])
  block('hazard', !!i, [['Stall', d.hazard.stall ? '1: load-use (ID needs a value still being loaded)' : '0'],
    ...(i ? [['ID reads', `x${i.rs1}, x${i.rs2}`]] as [string, string][] : []),
    ...(d.ex ? [['EX writes', `x${d.ex.rd}${d.ex.control.memRead ? ' (load)' : ''}`]] as [string, string][] : [])], d.hazard.stall ? {} : {})

  // ---------------------------------------------------------------- EX
  const e = d.ex
  const ex = !!e
  for (const id of ['exPc4', 'exRd', 'exRs', 'ctrlEx']) set(id, ex)
  if (e) {
    wires.exPc4.value = e.pcPlus4
    wires.exRd.value = e.rd
    wires.exRd.text = reg(e.rd)
    wires.exRs.text = `x${e.rs1}, x${e.rs2}`
    wires.ctrlEx.text = e.control.aluOp || 'ctrl'
  }
  const cE = e?.control
  const usesA = !!cE && cE.srcA === 'rs1' && cE.aluOp !== ''
  const usesB = !!cE && (cE.srcB === 'rs2' && cE.aluOp !== '' || cE.memWrite)
  const usesTarget = !!cE && (cE.branch || cE.jump)
  const jalr = !!cE && cE.jump && cE.aluOp !== ''
  set('exA', ex && e!.forwardA === 0 && usesA, e?.rs1Read)
  set('exB', ex && e!.forwardB === 0 && usesB, e?.rs2Read)
  set('opA', usesA, e?.rs1Value)
  set('opB', usesB, e?.rs2Value)
  set('storeData', ex && !!cE?.memWrite, e?.rs2Value)
  set('exPc', ex && (usesTarget || cE?.srcA === 'pc'), e?.pc)
  set('exPcSrcA', ex && cE?.srcA === 'pc', e?.pc)
  set('zero', ex && cE?.srcA === 'zero', 0)
  set('exImm', ex && cE?.srcB === 'imm' && cE.aluOp !== '', e?.imm)
  set('exImmTgt', ex && usesTarget && !jalr, e?.imm)
  set('aluA', ex && cE?.aluOp !== '', e?.srcA)
  set('aluB', ex && cE?.aluOp !== '', e?.srcB)
  set('aluOut', ex && cE?.aluOp !== '', e?.aluResult)
  set('tgtSum', ex && usesTarget && !jalr, e?.branchTarget)
  set('aluTgt', jalr, e?.aluResult)
  set('aluBranch', ex && !!cE?.branch, e?.aluResult)
  const fwd = (sel: number | undefined, from: 1 | 2): WireState['emphasis'] => (sel === from ? 'forward' : undefined)
  set('fwdExMem', e?.forwardA === 1 || e?.forwardB === 1, d.mem?.aluResult, { emphasis: e?.forwardA === 1 || e?.forwardB === 1 ? 'forward' : undefined })
  set('fwdExMemA', e?.forwardA === 1, d.mem?.aluResult, { emphasis: fwd(e?.forwardA, 1) })
  set('fwdExMemB', e?.forwardB === 1, d.mem?.aluResult, { emphasis: fwd(e?.forwardB, 1) })
  const storeFwd = !!d.mem?.forwardStore
  const wbFwd = e?.forwardA === 2 || e?.forwardB === 2   // the trunk up to EX; store forwarding has its own branch
  set('fwdMemWb', wbFwd, d.wb?.result, { emphasis: wbFwd ? 'forward' : undefined })
  set('fwdMemWbA', e?.forwardA === 2, d.wb?.result, { emphasis: fwd(e?.forwardA, 2) })
  set('fwdMemWbB', e?.forwardB === 2, d.wb?.result, { emphasis: fwd(e?.forwardB, 2) })
  set('fwdMemWbStore', storeFwd, d.wb?.result, { emphasis: storeFwd ? 'forward' : undefined })
  set('selFwdA', !!e && e.forwardA !== 0, undefined, { text: String(e?.forwardA ?? 0), emphasis: e?.forwardA ? 'forward' : undefined })
  set('selFwdB', !!e && e.forwardB !== 0, undefined, { text: String(e?.forwardB ?? 0), emphasis: e?.forwardB ? 'forward' : undefined })
  set('selStore', storeFwd, undefined, { text: yes(storeFwd), emphasis: storeFwd ? 'forward' : undefined })
  set('selSrcA', ex && cE?.srcA !== 'rs1', undefined, { text: cE?.srcA })
  set('selSrcB', ex && cE?.srcB === 'imm', undefined, { text: cE?.srcB })
  set('aluOp', ex && cE?.aluOp !== '', undefined, { text: cE?.aluOp || '–' })
  set('selTgt', jalr, undefined, { text: yes(jalr) })
  set('branchCtrl', usesTarget, undefined, { text: cE?.branch ? 'Branch' : cE?.jump ? 'Jump' : '0' })
  set('exTarget', d.pcSrc === 'ex', d.ex?.nextPc, d.pcSrc === 'ex' ? { emphasis: 'flush' } : {})
  set('redirect', d.hazard.flush, undefined, { text: yes(d.hazard.flush), ...(d.hazard.flush ? { emphasis: 'flush' as const } : {}) })
  set('flushIfId', d.hazard.flush, undefined, d.hazard.flush ? { emphasis: 'flush' } : {})
  set('flushIdEx', d.hazard.flush, undefined, d.hazard.flush ? { emphasis: 'flush' } : {})
  const muxRows = (sel: number, names: string[], value?: number): [string, string][] => [['Select', `${sel}: ${names[sel]}`], ['Output', value !== undefined ? hex(value) : '–']]
  block('fwdA', usesA, e ? muxRows(e.forwardA, ['ID/EX', 'EX/MEM', 'MEM/WB'], e.rs1Value) : [], { select: e?.forwardA })
  block('fwdB', usesB, e ? muxRows(e.forwardB, ['ID/EX', 'EX/MEM', 'MEM/WB'], e.rs2Value) : [], { select: e?.forwardB })
  block('srcA', ex && cE?.aluOp !== '', e ? muxRows(SRC_A[e.control.srcA], ['rs1', 'PC', '0'], e.srcA) : [], { select: cE ? SRC_A[cE.srcA] : undefined })
  block('srcB', ex && cE?.aluOp !== '', e ? muxRows(SRC_B[e.control.srcB], ['rs2', 'Imm'], e.srcB) : [], { select: cE ? SRC_B[cE.srcB] : undefined })
  block('alu', ex && cE?.aluOp !== '', e ? [['Operation', e.control.aluOp || 'unused'], ['A', `${hex(e.srcA)} (${e.srcA | 0})`], ['B', `${hex(e.srcB)} (${e.srcB | 0})`],
    ['Result', `${hex(e.aluResult)} (${e.aluResult | 0})`], ...(e.control.branch ? [['Zero', yes(e.aluResult === 0)]] as [string, string][] : [])] : [],
    { op: cE?.aluOp || undefined, inner: e && cE?.aluOp ? [{ text: short(e.aluResult) }] : [] })
  block('tgtAdd', usesTarget && !jalr, e ? [['PC', hex(e.pc)], ['Imm', `${hex(e.imm)} (${e.imm | 0})`], ['Target', hex(e.branchTarget)]] : [])
  block('tgtMux', usesTarget, e && usesTarget ? muxRows(jalr ? 1 : 0, ['PC+imm', 'ALU (jalr)'], jalr ? e.aluResult & ~1 : e.branchTarget) : [], { select: usesTarget ? (jalr ? 1 : 0) : undefined })
  block('branch', usesTarget, e && usesTarget ? [['Taken', e.taken ? 'yes' : 'no'], ['Next PC', hex(e.nextPc)], ['Predicted', hex(e.predicted)],
    ['Result', e.mispredicted ? 'mispredicted: flush IF, ID; redirect' : 'prediction correct']] : [])
  block('forward', ex, e ? [['ForwardA', ['0: ID/EX', '1: EX/MEM', '2: MEM/WB'][e.forwardA]], ['ForwardB', ['0: ID/EX', '1: EX/MEM', '2: MEM/WB'][e.forwardB]],
    ['Store data', storeFwd ? 'from MEM/WB' : 'from EX/MEM'], ['EX reads', `x${e.rs1}, x${e.rs2}`],
    ...(d.mem ? [['EX/MEM writes', `x${d.mem.rd}${d.mem.control.regWrite ? '' : ' (no RegWrite)'}`]] as [string, string][] : []),
    ...(d.wb ? [['MEM/WB writes', `x${d.wb.rd}${d.wb.regWrite ? '' : ' (no RegWrite)'}`]] as [string, string][] : [])] : [])

  // ---------------------------------------------------------------- MEM
  const m = d.mem
  const cM = m?.control
  const accesses = !!cM && (cM.memRead || cM.memWrite)
  for (const id of ['memPc4', 'memRdNum', 'ctrlMem']) set(id, !!m)
  if (m) {
    wires.memPc4.value = m.pcPlus4
    wires.memRdNum.value = m.rd
    wires.memRdNum.text = reg(m.rd)
    wires.ctrlMem.text = cM!.memWrite ? 'MemWrite' : cM!.memRead ? 'MemRead' : 'ctrl'
  }
  set('memAddr', accesses, m?.addr ?? m?.aluResult)
  set('memAlu', !!m && !accesses && !cM?.jump, m?.aluResult)
  set('memStore', !!cM?.memWrite && !storeFwd, m?.rs2Read)
  set('memWd', !!cM?.memWrite, m?.writeData)
  set('memRd', !!cM?.memRead, m?.readData)
  set('memWrite', accesses, undefined, { text: cM?.memWrite ? 'MemWrite 1' : cM?.memRead ? 'MemRead 1' : '0' })
  set('exMemRd', !!m && !!cM?.regWrite, undefined, m ? { text: `rd x${m.rd}` } : {})
  block('storeMux', !!cM?.memWrite, m && cM?.memWrite ? muxRows(storeFwd ? 1 : 0, ['EX/MEM', 'MEM/WB'], m.writeData) : [], { select: cM?.memWrite ? (storeFwd ? 1 : 0) : undefined })
  block('dmem', accesses, m && accesses ? [['Access', cM!.memWrite ? 'write' : 'read'], ['Address', hex(m.addr ?? m.aluResult)], ['Size', `${m.size ?? '–'} bytes`],
    cM!.memWrite ? ['Write data', hex(m.writeData)] : ['Read data', m.readData !== undefined ? hex(m.readData) : '–'], ...(m.trap ? [['Trap', 'taken here']] as [string, string][] : [])] : [],
    { inner: m && accesses ? [
      { text: cM!.memWrite ? 'STORE' : 'LOAD', color: cM!.memWrite ? 'var(--tone-green)' : 'var(--tone-blue)', pill: true },
      { text: `[${short(m.addr ?? m.aluResult)}]` },
      { text: cM!.memWrite ? `← ${short(m.writeData)}` : `→ ${m.readData !== undefined ? short(m.readData) : '–'}`, color: 'var(--text-primary)' },
      ...cachePill(c?.cache?.d, 'D$'),
    ] : m?.trap ? [{ text: 'TRAP', color: 'var(--tone-red)', pill: true }] : [] })

  // ---------------------------------------------------------------- WB
  const w = d.wb
  set('wbPc4', w?.resultSrc === 'pc+4', w?.result)
  set('wbAlu', w?.resultSrc === 'alu', w?.result)
  set('wbMem', w?.resultSrc === 'mem', w?.result)
  set('result', !!w?.regWrite, w?.result)
  set('wbRd', !!w?.regWrite, w?.rd, w ? { text: reg(w.rd) } : {})
  set('regWrite', !!w?.regWrite, undefined, { text: yes(!!w?.regWrite) })
  set('resultSrc', !!w, undefined, { text: w?.resultSrc })
  set('memWbRd', !!w?.regWrite, undefined, w ? { text: `rd x${w.rd}` } : {})
  block('resultMux', !!w?.regWrite, !w ? [] : w.resultSrc === 'csr' ? [['Select', 'the CSR value read in MEM'], ['Output', hex(w.result)]]
    : muxRows(RESULT[w.resultSrc], ['PC+4', 'ALU', 'Mem'], w.result), { select: w && w.resultSrc !== 'csr' ? RESULT[w.resultSrc] : undefined })

  // ---------------------------------------------------------------- pipeline registers (what each holds this cycle)
  pillars['IF/ID'] = { hold: d.hazard.stall, flush: d.hazard.flush, bubble: !i,
    rows: i ? [['PC', hex(i.pc)], ['PC+4', hex(i.pc + 4)], ['Instr', hex(i.instr)]] : [] }
  pillars['ID/EX'] = { flush: d.hazard.flush, bubble: !e,
    rows: e ? [['PC', hex(e.pc)], ['rs1 val', hex(e.rs1Read)], ['rs2 val', hex(e.rs2Read)], ['Imm', hex(e.imm)], ['rd', reg(e.rd)], ['rs1, rs2', `x${e.rs1}, x${e.rs2}`],
      ...controlRows(e.control)] : [] }
  pillars['EX/MEM'] = { bubble: !m,
    rows: m ? [['ALU', hex(m.aluResult)], ['Store', hex(m.rs2Read)], ['rd', reg(m.rd)], ['PC+4', hex(m.pcPlus4)], ...controlRows(m.control).filter(([k]) => ['RegWrite', 'MemRead', 'MemWrite', 'ResultSrc'].includes(k))] : [] }
  pillars['MEM/WB'] = { bubble: !w,
    rows: w ? [['Result', hex(w.result)], ['rd', reg(w.rd)], ['RegWrite', yes(w.regWrite)], ['ResultSrc', w.resultSrc]] : [] }

  return { wires, blocks, pillars, headers }
}
