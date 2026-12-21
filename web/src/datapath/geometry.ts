// Geometry of the pipelined datapath schematic: every block and wire, on a 2px-aligned grid in a fixed
// coordinate space (VIEW). Data flows left to right through the stages; control runs along the top lane,
// and the hazard / forwarding logic and the write-back and forwarding returns along the bottom lane.
//
// Wires name what they carry; signals.ts gives each one its value and state for a cycle.
import type { StageName } from '../sim/types'

// Text is sized in these units: at 100% zoom one unit is one screen pixel. The width ends just past the
// write-back returns (x 1504), leaving the WB header room for its instruction.
export const VIEW = { w: 1580, h: 870 }

// ---- tracks: the y of each value as it passes through the pipeline registers
export const Y = {
  header: 0, headerH: 44,
  loopEx: 62, loopPc4: 78, regWrite: 94,          // top lane: returns to the PC mux, RegWrite to the register file
  pillarTop: 116, ctrl: 138, pc4: 200, pc: 250,
  instr: 380,                                      // IF/ID only
  a: 340, b: 420, imm: 500, store: 540, rd: 600, rs: 630, // ID/EX ...
  alu: 415, aluWb: 340, mem: 460,                  // EX/MEM, MEM/WB
  pillarBot: 660,
  flush: 690, unitTop: 712, unitBot: 762, stall: 786, fwdEx: 806, wbRd: 826, result: 846,
}

// ---- pipeline registers
export const PILLAR_W = 34
export const PILLARS = [
  { id: 'IF/ID', x: 300, after: 'IF' as StageName, slots: [['PC+4', Y.pc4], ['PC', Y.pc], ['Instr', Y.instr]] },
  { id: 'ID/EX', x: 650, after: 'ID' as StageName, slots: [['Ctrl', Y.ctrl], ['PC+4', Y.pc4], ['PC', Y.pc], ['rs1 val', Y.a], ['rs2 val', Y.b], ['Imm', Y.imm], ['rd', Y.rd], ['rs1/rs2', Y.rs]] },
  { id: 'EX/MEM', x: 1100, after: 'EX' as StageName, slots: [['Ctrl', Y.ctrl], ['PC+4', Y.pc4], ['ALU', Y.alu], ['Store', Y.store], ['rd', Y.rd]] },
  { id: 'MEM/WB', x: 1360, after: 'MEM' as StageName, slots: [['Ctrl', Y.ctrl], ['PC+4', Y.pc4], ['ALU', Y.aluWb], ['Mem', Y.mem], ['rd', Y.rd]] },
] as const
const P = (i: number) => PILLARS[i].x
const Q = (i: number) => PILLARS[i].x + PILLAR_W

// Stage columns (between pipeline registers), for the header strip and background bands.
export const STAGE_COLUMNS: { stage: StageName; x0: number; x1: number }[] = [
  { stage: 'IF', x0: 0, x1: P(0) },
  { stage: 'ID', x0: Q(0), x1: P(1) },
  { stage: 'EX', x0: Q(1), x1: P(2) },
  { stage: 'MEM', x0: Q(2), x1: P(3) },
  { stage: 'WB', x0: Q(3), x1: VIEW.w },
]

// ---- blocks
export type BlockKind = 'mux' | 'alu' | 'adder' | 'memory' | 'unit' | 'reg'
export interface Block {
  id: string
  name: string
  label?: string             // drawn inside the block when the name is too long to fit
  tag?: string               // multiplexers: short name drawn above (below with tagBelow)
  tagBelow?: boolean
  kind: BlockKind
  stage: StageName
  x: number; y: number; w: number; h: number
  inputs?: string[]          // multiplexers: input names, top to bottom (index = select value)
  pins?: { label: string; x: number; y: number; anchor?: 'start' | 'end' | 'middle' }[]
  about: string              // what it does, for the inspector
}

// A multiplexer whose inputs sit at the given ys (body extends 14px beyond the first and last).
function mux(id: string, name: string, tag: string, stage: StageName, x: number, ys: number[], inputs: string[], about: string): Block {
  return { id, name, tag, kind: 'mux', stage, x, y: ys[0] - 14, w: 22, h: ys[ys.length - 1] - ys[0] + 28, inputs, about }
}
export const muxInputY = (b: Block, i: number) => b.y + 14 + (i * (b.h - 28)) / Math.max(1, (b.inputs?.length ?? 1) - 1)
export const muxOutY = (b: Block) => b.y + b.h / 2

export const BLOCKS: Block[] = [
  // IF
  mux('pcMux', 'Next-PC mux', 'NextPC', 'IF', 44, [Y.pc - 30, Y.pc, Y.pc + 30], ['PC+4', 'BTB target', 'EX target'],
    'Chooses the next fetch address: PC+4, the target the branch target buffer predicts, or the corrected target from EX after a misprediction.'),
  { id: 'pc', name: 'PC', kind: 'reg', stage: 'IF', x: 86, y: Y.pc - 25, w: 44, h: 50, about: 'The program counter. It holds its value while the hazard unit stalls the pipeline.' },
  { id: 'pcAdd', name: 'PC + 4', kind: 'adder', stage: 'IF', x: 170, y: Y.pc4 - 30, w: 40, h: 60, about: 'Adds 4 to the PC: the next sequential instruction.' },
  { id: 'imem', name: 'Instruction memory', kind: 'memory', stage: 'IF', x: 160, y: 310, w: 110, h: 120,
    pins: [{ label: 'A', x: 166, y: 344 }, { label: 'RD', x: 264, y: Y.instr + 4, anchor: 'end' }],
    about: 'Reads the 32-bit instruction at the PC.' },
  { id: 'btb', name: 'Branch predictor', label: 'BTB', kind: 'unit', stage: 'IF', x: 160, y: 470, w: 110, h: 50,
    about: 'Predicts whether this is a taken branch or jump and where it goes: the branch target buffer, with 2-bit counters by default or the gshare table indexed by branch history, and the return-address stack for returns when it is on.' },
  // ID
  { id: 'control', name: 'Control unit', label: 'Control', kind: 'unit', stage: 'ID', x: 400, y: 118, w: 130, h: 52,
    about: 'Decodes the opcode into the control signals that travel with the instruction: RegWrite, MemRead, MemWrite, Branch, Jump, the ALU sources and operation, and the write-back source.' },
  { id: 'regfile', name: 'Register file', kind: 'memory', stage: 'ID', x: 420, y: 310, w: 150, h: 160,
    pins: [{ label: 'A1', x: 426, y: Y.a + 4 }, { label: 'A2', x: 426, y: Y.instr + 4 }, { label: 'A3', x: 426, y: 424 }, { label: 'WD3', x: 426, y: 454 },
      { label: 'RD1', x: 564, y: Y.a + 4, anchor: 'end' }, { label: 'RD2', x: 564, y: Y.b + 4, anchor: 'end' }, { label: 'WE3', x: 535, y: 346, anchor: 'end' }],
    about: 'Reads rs1 and rs2 in the second half of the cycle; write-back writes rd in the first half, so a value written this cycle is read correctly.' },
  { id: 'immGen', name: 'Immediate generator', label: 'Imm gen', kind: 'unit', stage: 'ID', x: 440, y: Y.imm - 20, w: 100, h: 40,
    about: 'Extracts and sign-extends the immediate for the instruction format (I, S, B, U, J).' },
  { id: 'hazard', name: 'Hazard detection unit', label: 'Hazard unit', kind: 'unit', stage: 'ID', x: 400, y: Y.unitTop, w: 180, h: 50,
    about: 'Stalls for one cycle when the instruction in ID needs the result of a load in EX (load-use), or, without forwarding, of any instruction not yet written back: it holds the PC and IF/ID and sends a bubble into EX.' },
  // EX
  mux('fwdA', 'Forward A mux', 'FwdA', 'EX', 720, [Y.a, Y.a + 20, Y.a + 40], ['ID/EX', 'EX/MEM', 'MEM/WB'],
    'The first operand: the register value read in ID, or a newer value forwarded from EX/MEM or MEM/WB.'),
  mux('fwdB', 'Forward B mux', 'FwdB', 'EX', 760, [Y.b, Y.b + 20, Y.b + 40], ['ID/EX', 'EX/MEM', 'MEM/WB'],
    'The second register operand (also the store data): the value read in ID, or one forwarded from EX/MEM or MEM/WB.'),
  mux('srcA', 'ALU source A', 'SrcA', 'EX', 810, [360, 380, 400], ['rs1', 'PC', '0'], 'ALU input A: rs1, the PC (auipc) or zero (lui).'),
  mux('srcB', 'ALU source B', 'SrcB', 'EX', 810, [440, 460], ['rs2', 'Imm'], 'ALU input B: rs2 or the immediate.'),
  { id: 'alu', name: 'ALU', kind: 'alu', stage: 'EX', x: 880, y: 350, w: 60, h: 130,
    about: 'Computes the result, the load/store address, or the comparison for a branch.' },
  { id: 'tgtAdd', name: 'Branch target adder', kind: 'adder', stage: 'EX', x: 880, y: Y.pc - 25, w: 40, h: 60, about: 'PC + immediate: the target of a branch or jal.' },
  mux('tgtMux', 'Target mux', 'Target', 'EX', 960, [255, 285], ['PC+imm', 'ALU (jalr)'], 'The jump target: PC + imm for branches and jal, rs1 + imm from the ALU for jalr.'),
  { id: 'branch', name: 'Branch resolution', label: 'Branch', kind: 'unit', stage: 'EX', x: 960, y: 460, w: 80, h: 40,
    about: 'Decides the real next PC from the comparison and compares it with the prediction made at fetch. A misprediction flushes IF and ID and redirects fetch.' },
  { id: 'forward', name: 'Forwarding unit', kind: 'unit', stage: 'EX', x: 720, y: Y.unitTop, w: 180, h: 50,
    about: 'Compares the source registers of the instruction in EX (and the store data register in MEM) with the destinations of the two older instructions and selects the newest value.' },
  // MEM
  mux('storeMux', 'Store data mux', 'StoreFwd', 'MEM', 1170, [Y.store, Y.store + 20], ['EX/MEM', 'MEM/WB'], 'Store data: the value from EX/MEM, or the result being written back (MEM/WB to MEM forwarding).'),
  { id: 'dmem', name: 'Data memory', kind: 'memory', stage: 'MEM', x: 1220, y: 380, w: 110, h: 200,
    pins: [{ label: 'A', x: 1226, y: Y.alu + 4 }, { label: 'WD', x: 1226, y: 554 }, { label: 'RD', x: 1324, y: Y.mem + 4, anchor: 'end' }, { label: 'WE', x: 1275, y: 414, anchor: 'middle' }],
    about: 'Loads and stores. Page faults and misaligned accesses trap here, which keeps traps precise.' },
  // WB
  mux('resultMux', 'Result mux', 'ResultSrc', 'WB', 1430, [360, 400, 440], ['PC+4', 'ALU', 'Mem'], 'The value written to rd: the ALU result, the loaded data, or PC+4 for jal and jalr.'),
]
BLOCKS.find((b) => b.id === 'fwdB')!.tagBelow = true   // above it sits the constant 0 of ALU source A
export const BLOCK = Object.fromEntries(BLOCKS.map((b) => [b.id, b])) as Record<string, Block>

// ---- wires
export type WireKind = 'data' | 'ctrl'
export interface Wire {
  id: string
  name: string
  stage: StageName
  kind: WireKind
  pts: [number, number][]
  ends: [string, string]       // block or pipeline-register ids at each end ('' for none)
  bits?: number                // 32 unless given
  arrow?: boolean              // arrowhead at the input: feedback paths that run right to left
}

/** Constant inputs, drawn as small badges feeding the wire that starts at (x, y). */
export const CONSTANTS: { text: string; x: number; y: number }[] = [
  { text: '4', x: 140, y: Y.pc4 + 15 },
  { text: '0', x: 796, y: 400 },
]

/** Where the source of an active bypass is labelled. */
export const BYPASS_LABELS: { wire: string; text: string; x: number; y: number }[] = [
  { wire: 'fwdExMem', text: 'EX/MEM → EX', x: 920, y: Y.fwdEx },
  { wire: 'fwdMemWb', text: 'MEM/WB → EX', x: 760, y: Y.result },
  { wire: 'fwdMemWbStore', text: 'MEM/WB → MEM', x: 1156, y: 700 },
]

const pcMux = BLOCK.pcMux, fwdA = BLOCK.fwdA, fwdB = BLOCK.fwdB, srcA = BLOCK.srcA, srcB = BLOCK.srcB
const tgtMux = BLOCK.tgtMux, storeMux = BLOCK.storeMux, resultMux = BLOCK.resultMux
const inY = muxInputY, outY = muxOutY
const outX = (b: Block) => b.x + b.w

export const WIRES: Wire[] = [
  // ---------------------------------------------------------------- IF
  { id: 'nextPc', name: 'Next PC', stage: 'IF', kind: 'data', pts: [[outX(pcMux), outY(pcMux)], [86, Y.pc]], ends: ['pcMux', 'pc'] },
  { id: 'pc', name: 'PC', stage: 'IF', kind: 'data', pts: [[130, Y.pc], [P(0), Y.pc]], ends: ['pc', 'IF/ID'] },
  { id: 'pcImem', name: 'PC → instruction memory', stage: 'IF', kind: 'data', pts: [[146, Y.pc], [146, 340], [160, 340]], ends: ['pc', 'imem'] },
  { id: 'pcAdd', name: 'PC → PC + 4', stage: 'IF', kind: 'data', pts: [[146, Y.pc], [146, Y.pc4 - 15], [170, Y.pc4 - 15]], ends: ['pc', 'pcAdd'] },
  { id: 'pcBtb', name: 'PC → BTB', stage: 'IF', kind: 'data', pts: [[146, 340], [146, 495], [160, 495]], ends: ['pc', 'btb'] },
  { id: 'four', name: 'Constant 4', stage: 'IF', kind: 'data', pts: [[148, Y.pc4 + 15], [170, Y.pc4 + 15]], ends: ['', 'pcAdd'] },
  { id: 'zero', name: 'Constant 0 (lui)', stage: 'EX', kind: 'data', pts: [[804, 400], [810, 400]], ends: ['', 'srcA'] },
  { id: 'pc4', name: 'PC + 4', stage: 'IF', kind: 'data', pts: [[210, Y.pc4], [P(0), Y.pc4]], ends: ['pcAdd', 'IF/ID'] },
  { id: 'pc4Loop', name: 'PC + 4 → next-PC mux', stage: 'IF', kind: 'data', arrow: true,
    pts: [[236, Y.pc4], [236, Y.loopPc4], [28, Y.loopPc4], [28, inY(pcMux, 0)], [44, inY(pcMux, 0)]], ends: ['pcAdd', 'pcMux'] },
  { id: 'btbTarget', name: 'Predicted target', stage: 'IF', kind: 'data', arrow: true,
    pts: [[215, 520], [215, 540], [12, 540], [12, inY(pcMux, 1)], [44, inY(pcMux, 1)]], ends: ['btb', 'pcMux'] },
  { id: 'instr', name: 'Instruction', stage: 'IF', kind: 'data', pts: [[270, Y.instr], [P(0), Y.instr]], ends: ['imem', 'IF/ID'] },

  // ---------------------------------------------------------------- ID
  { id: 'idPc4', name: 'PC + 4', stage: 'ID', kind: 'data', pts: [[Q(0), Y.pc4], [P(1), Y.pc4]], ends: ['IF/ID', 'ID/EX'] },
  { id: 'idPc', name: 'PC', stage: 'ID', kind: 'data', pts: [[Q(0), Y.pc], [P(1), Y.pc]], ends: ['IF/ID', 'ID/EX'] },
  { id: 'idInstr', name: 'Instruction', stage: 'ID', kind: 'data', pts: [[Q(0), Y.instr], [356, Y.instr]], ends: ['IF/ID', ''] },
  { id: 'opcode', name: 'opcode [6:0], funct3, funct7', stage: 'ID', kind: 'data', bits: 17, pts: [[356, Y.instr], [356, 150], [400, 150]], ends: ['IF/ID', 'control'] },
  { id: 'rs1Addr', name: 'rs1 [19:15]', stage: 'ID', kind: 'data', bits: 5, pts: [[356, Y.instr], [356, Y.a], [420, Y.a]], ends: ['IF/ID', 'regfile'] },
  { id: 'rs2Addr', name: 'rs2 [24:20]', stage: 'ID', kind: 'data', bits: 5, pts: [[356, Y.instr], [420, Y.instr]], ends: ['IF/ID', 'regfile'] },
  { id: 'immIn', name: 'Instruction → immediate generator', stage: 'ID', kind: 'data', pts: [[356, Y.instr], [356, Y.imm], [440, Y.imm]], ends: ['IF/ID', 'immGen'] },
  { id: 'rdId', name: 'rd [11:7]', stage: 'ID', kind: 'data', bits: 5, pts: [[356, Y.imm], [356, Y.rd], [P(1), Y.rd]], ends: ['IF/ID', 'ID/EX'] },
  { id: 'rsId', name: 'rs1, rs2 numbers', stage: 'ID', kind: 'data', bits: 10, pts: [[356, Y.rd], [356, Y.rs], [P(1), Y.rs]], ends: ['IF/ID', 'ID/EX'] },
  { id: 'hazardIn', name: 'rs1, rs2 → hazard unit', stage: 'ID', kind: 'ctrl', bits: 10, pts: [[356, Y.rs], [356, 737], [400, 737]], ends: ['IF/ID', 'hazard'] },
  { id: 'rd1', name: 'Register rs1 value', stage: 'ID', kind: 'data', pts: [[570, Y.a], [P(1), Y.a]], ends: ['regfile', 'ID/EX'] },
  { id: 'rd2', name: 'Register rs2 value', stage: 'ID', kind: 'data', pts: [[570, Y.b], [P(1), Y.b]], ends: ['regfile', 'ID/EX'] },
  { id: 'imm', name: 'Immediate', stage: 'ID', kind: 'data', pts: [[540, Y.imm], [P(1), Y.imm]], ends: ['immGen', 'ID/EX'] },
  { id: 'ctrlId', name: 'Control signals', stage: 'ID', kind: 'ctrl', bits: 10, pts: [[530, Y.ctrl], [P(1), Y.ctrl]], ends: ['control', 'ID/EX'] },
  { id: 'exHazard', name: 'ID/EX rd, MemRead → hazard unit', stage: 'EX', kind: 'ctrl', bits: 6, pts: [[656, Y.pillarBot], [656, 737], [580, 737]], ends: ['ID/EX', 'hazard'] },
  { id: 'stall', name: 'Stall (hold PC and IF/ID)', stage: 'ID', kind: 'ctrl', bits: 1,
    pts: [[440, Y.unitBot], [440, Y.stall], [108, Y.stall], [108, Y.pc + 25]], ends: ['hazard', 'pc'] },
  { id: 'stallIfId', name: 'Stall → IF/ID', stage: 'ID', kind: 'ctrl', bits: 1, pts: [[308, Y.stall], [308, Y.pillarBot]], ends: ['hazard', 'IF/ID'] },

  // ---------------------------------------------------------------- EX
  { id: 'exPc4', name: 'PC + 4', stage: 'EX', kind: 'data', pts: [[Q(1), Y.pc4], [P(2), Y.pc4]], ends: ['ID/EX', 'EX/MEM'] },
  { id: 'exPc', name: 'PC', stage: 'EX', kind: 'data', pts: [[Q(1), Y.pc], [880, Y.pc]], ends: ['ID/EX', 'tgtAdd'] },
  { id: 'exPcSrcA', name: 'PC → ALU source A', stage: 'EX', kind: 'data', pts: [[796, Y.pc], [796, inY(srcA, 1)], [810, inY(srcA, 1)]], ends: ['ID/EX', 'srcA'] },
  { id: 'exA', name: 'rs1 value (ID/EX)', stage: 'EX', kind: 'data', pts: [[Q(1), Y.a], [720, Y.a]], ends: ['ID/EX', 'fwdA'] },
  { id: 'exB', name: 'rs2 value (ID/EX)', stage: 'EX', kind: 'data', pts: [[Q(1), Y.b], [760, Y.b]], ends: ['ID/EX', 'fwdB'] },
  { id: 'opA', name: 'Operand rs1', stage: 'EX', kind: 'data', pts: [[outX(fwdA), outY(fwdA)], [810, inY(srcA, 0)]], ends: ['fwdA', 'srcA'] },
  { id: 'opB', name: 'Operand rs2', stage: 'EX', kind: 'data', pts: [[outX(fwdB), outY(fwdB)], [810, inY(srcB, 0)]], ends: ['fwdB', 'srcB'] },
  { id: 'storeData', name: 'Store data', stage: 'EX', kind: 'data', pts: [[790, outY(fwdB)], [790, Y.store], [P(2), Y.store]], ends: ['fwdB', 'EX/MEM'] },
  { id: 'exImm', name: 'Immediate', stage: 'EX', kind: 'data', pts: [[Q(1), Y.imm], [804, Y.imm], [804, inY(srcB, 1)], [810, inY(srcB, 1)]], ends: ['ID/EX', 'srcB'] },
  { id: 'exImmTgt', name: 'Immediate → target adder', stage: 'EX', kind: 'data', pts: [[804, inY(srcB, 1)], [804, Y.pc + 25], [880, Y.pc + 25]], ends: ['ID/EX', 'tgtAdd'] },
  { id: 'aluA', name: 'ALU input A', stage: 'EX', kind: 'data', pts: [[outX(srcA), outY(srcA)], [880, outY(srcA)]], ends: ['srcA', 'alu'] },
  { id: 'aluB', name: 'ALU input B', stage: 'EX', kind: 'data', pts: [[outX(srcB), outY(srcB)], [880, outY(srcB)]], ends: ['srcB', 'alu'] },
  { id: 'aluOut', name: 'ALU result', stage: 'EX', kind: 'data', pts: [[940, Y.alu], [P(2), Y.alu]], ends: ['alu', 'EX/MEM'] },
  { id: 'tgtSum', name: 'PC + immediate', stage: 'EX', kind: 'data', pts: [[920, 255], [960, 255]], ends: ['tgtAdd', 'tgtMux'] },
  { id: 'aluTgt', name: 'ALU result → target mux (jalr)', stage: 'EX', kind: 'data', pts: [[950, Y.alu], [950, inY(tgtMux, 1)], [960, inY(tgtMux, 1)]], ends: ['alu', 'tgtMux'] },
  { id: 'aluBranch', name: 'Comparison → branch resolution', stage: 'EX', kind: 'data', pts: [[950, Y.alu], [950, 480], [960, 480]], ends: ['alu', 'branch'] },
  { id: 'exTarget', name: 'Corrected target → next-PC mux', stage: 'EX', kind: 'data', arrow: true,
    pts: [[outX(tgtMux), outY(tgtMux)], [1000, outY(tgtMux)], [1000, Y.loopEx], [20, Y.loopEx], [20, inY(pcMux, 2)], [44, inY(pcMux, 2)]], ends: ['tgtMux', 'pcMux'] },
  { id: 'redirect', name: 'Mispredict: redirect fetch, flush IF and ID', stage: 'EX', kind: 'ctrl', bits: 1,
    pts: [[1000, 500], [1000, Y.flush], [55, Y.flush], [55, pcMux.y + pcMux.h]], ends: ['branch', 'pcMux'] },
  { id: 'flushIfId', name: 'Flush IF/ID', stage: 'EX', kind: 'ctrl', bits: 1, pts: [[326, Y.flush], [326, Y.pillarBot]], ends: ['branch', 'IF/ID'] },
  { id: 'flushIdEx', name: 'Flush ID/EX', stage: 'EX', kind: 'ctrl', bits: 1, pts: [[667, Y.flush], [667, Y.pillarBot]], ends: ['branch', 'ID/EX'] },
  { id: 'exRd', name: 'rd', stage: 'EX', kind: 'data', bits: 5, pts: [[Q(1), Y.rd], [P(2), Y.rd]], ends: ['ID/EX', 'EX/MEM'] },
  { id: 'exRs', name: 'rs1, rs2 → forwarding unit', stage: 'EX', kind: 'ctrl', bits: 10, pts: [[678, Y.pillarBot], [678, 737], [720, 737]], ends: ['ID/EX', 'forward'] },
  { id: 'ctrlEx', name: 'Control signals', stage: 'EX', kind: 'ctrl', bits: 6, pts: [[Q(1), Y.ctrl], [P(2), Y.ctrl]], ends: ['ID/EX', 'EX/MEM'] },
  { id: 'selSrcA', name: 'ALUSrcA', stage: 'EX', kind: 'ctrl', bits: 2, pts: [[821, Y.ctrl], [821, srcA.y]], ends: ['ID/EX', 'srcA'] },
  { id: 'selSrcB', name: 'ALUSrcB', stage: 'EX', kind: 'ctrl', bits: 1, pts: [[850, Y.ctrl], [850, 490], [821, 490], [821, srcB.y + srcB.h]], ends: ['ID/EX', 'srcB'] },
  { id: 'aluOp', name: 'ALU operation', stage: 'EX', kind: 'ctrl', bits: 5, pts: [[930, Y.ctrl], [930, 376]], ends: ['ID/EX', 'alu'] },
  { id: 'selTgt', name: 'Jump register (jalr)', stage: 'EX', kind: 'ctrl', bits: 1, pts: [[971, Y.ctrl], [971, tgtMux.y]], ends: ['ID/EX', 'tgtMux'] },
  { id: 'branchCtrl', name: 'Branch, Jump', stage: 'EX', kind: 'ctrl', bits: 2, pts: [[1056, Y.ctrl], [1056, 480], [1040, 480]], ends: ['ID/EX', 'branch'] },
  { id: 'selFwdA', name: 'ForwardA', stage: 'EX', kind: 'ctrl', bits: 2, pts: [[731, Y.unitTop], [731, fwdA.y + fwdA.h]], ends: ['forward', 'fwdA'] },
  { id: 'selFwdB', name: 'ForwardB', stage: 'EX', kind: 'ctrl', bits: 2, pts: [[771, Y.unitTop], [771, fwdB.y + fwdB.h]], ends: ['forward', 'fwdB'] },
  // forwarding returns
  { id: 'fwdExMem', name: 'EX/MEM ALU result (forwarded)', stage: 'MEM', kind: 'data',
    pts: [[1146, Y.alu], [1146, Y.fwdEx], [692, Y.fwdEx], [692, inY(fwdB, 1)]], ends: ['EX/MEM', ''] },
  { id: 'fwdExMemA', name: 'EX/MEM → Forward A', stage: 'MEM', kind: 'data', pts: [[692, inY(fwdB, 1)], [692, inY(fwdA, 1)], [720, inY(fwdA, 1)]], ends: ['EX/MEM', 'fwdA'] },
  { id: 'fwdExMemB', name: 'EX/MEM → Forward B', stage: 'MEM', kind: 'data', pts: [[692, inY(fwdB, 1)], [760, inY(fwdB, 1)]], ends: ['EX/MEM', 'fwdB'] },
  { id: 'fwdMemWb', name: 'MEM/WB result (forwarded)', stage: 'WB', kind: 'data', pts: [[700, Y.result], [700, inY(fwdB, 2)]], ends: ['resultMux', ''] },
  { id: 'fwdMemWbA', name: 'MEM/WB → Forward A', stage: 'WB', kind: 'data', pts: [[700, inY(fwdB, 2)], [700, inY(fwdA, 2)], [720, inY(fwdA, 2)]], ends: ['resultMux', 'fwdA'] },
  { id: 'fwdMemWbB', name: 'MEM/WB → Forward B', stage: 'WB', kind: 'data', pts: [[700, inY(fwdB, 2)], [760, inY(fwdB, 2)]], ends: ['resultMux', 'fwdB'] },
  { id: 'fwdMemWbStore', name: 'MEM/WB → store data', stage: 'WB', kind: 'data', pts: [[1156, Y.result], [1156, inY(storeMux, 1)], [1170, inY(storeMux, 1)]], ends: ['resultMux', 'storeMux'] },
  { id: 'exMemRd', name: 'EX/MEM rd, RegWrite → forwarding unit', stage: 'MEM', kind: 'ctrl', bits: 6, pts: [[1117, Y.pillarBot], [1117, 724], [900, 724]], ends: ['EX/MEM', 'forward'] },
  { id: 'memWbRd', name: 'MEM/WB rd, RegWrite → forwarding unit', stage: 'WB', kind: 'ctrl', bits: 6, pts: [[1377, Y.pillarBot], [1377, 740], [900, 740]], ends: ['MEM/WB', 'forward'] },
  { id: 'selStore', name: 'Store forward select', stage: 'MEM', kind: 'ctrl', bits: 1, pts: [[900, 756], [1181, 756], [1181, storeMux.y + storeMux.h]], ends: ['forward', 'storeMux'] },

  // ---------------------------------------------------------------- MEM
  { id: 'memPc4', name: 'PC + 4', stage: 'MEM', kind: 'data', pts: [[Q(2), Y.pc4], [P(3), Y.pc4]], ends: ['EX/MEM', 'MEM/WB'] },
  { id: 'memAddr', name: 'Address (ALU result)', stage: 'MEM', kind: 'data', pts: [[Q(2), Y.alu], [1220, Y.alu]], ends: ['EX/MEM', 'dmem'] },
  { id: 'memAlu', name: 'ALU result', stage: 'MEM', kind: 'data', pts: [[1200, Y.alu], [1200, Y.aluWb], [P(3), Y.aluWb]], ends: ['EX/MEM', 'MEM/WB'] },
  { id: 'memStore', name: 'Store data (EX/MEM)', stage: 'MEM', kind: 'data', pts: [[Q(2), Y.store], [1170, Y.store]], ends: ['EX/MEM', 'storeMux'] },
  { id: 'memWd', name: 'Write data', stage: 'MEM', kind: 'data', pts: [[outX(storeMux), outY(storeMux)], [1220, outY(storeMux)]], ends: ['storeMux', 'dmem'] },
  { id: 'memRd', name: 'Read data', stage: 'MEM', kind: 'data', pts: [[1330, Y.mem], [P(3), Y.mem]], ends: ['dmem', 'MEM/WB'] },
  { id: 'memRdNum', name: 'rd', stage: 'MEM', kind: 'data', bits: 5, pts: [[Q(2), Y.rd], [P(3), Y.rd]], ends: ['EX/MEM', 'MEM/WB'] },
  { id: 'ctrlMem', name: 'Control signals', stage: 'MEM', kind: 'ctrl', bits: 3, pts: [[Q(2), Y.ctrl], [P(3), Y.ctrl]], ends: ['EX/MEM', 'MEM/WB'] },
  { id: 'memWrite', name: 'MemWrite, MemRead', stage: 'MEM', kind: 'ctrl', bits: 2, pts: [[1275, Y.ctrl], [1275, 380]], ends: ['EX/MEM', 'dmem'] },

  // ---------------------------------------------------------------- WB
  { id: 'wbPc4', name: 'PC + 4', stage: 'WB', kind: 'data', pts: [[Q(3), Y.pc4], [1410, Y.pc4], [1410, inY(resultMux, 0)], [1430, inY(resultMux, 0)]], ends: ['MEM/WB', 'resultMux'] },
  { id: 'wbAlu', name: 'ALU result', stage: 'WB', kind: 'data', pts: [[Q(3), Y.aluWb], [1400, Y.aluWb], [1400, inY(resultMux, 1)], [1430, inY(resultMux, 1)]], ends: ['MEM/WB', 'resultMux'] },
  { id: 'wbMem', name: 'Loaded data', stage: 'WB', kind: 'data', pts: [[Q(3), Y.mem], [1416, Y.mem], [1416, inY(resultMux, 2)], [1430, inY(resultMux, 2)]], ends: ['MEM/WB', 'resultMux'] },
  { id: 'result', name: 'Result → register file', stage: 'WB', kind: 'data', arrow: true,
    pts: [[outX(resultMux), outY(resultMux)], [1500, outY(resultMux)], [1500, Y.result], [390, Y.result], [390, 450], [420, 450]], ends: ['resultMux', 'regfile'] },
  { id: 'wbRd', name: 'rd → register file', stage: 'WB', kind: 'data', bits: 5, arrow: true,
    pts: [[Q(3), Y.rd], [1480, Y.rd], [1480, Y.wbRd], [400, Y.wbRd], [400, 420], [420, 420]], ends: ['MEM/WB', 'regfile'] },
  { id: 'regWrite', name: 'RegWrite', stage: 'WB', kind: 'ctrl', bits: 1, arrow: true,
    pts: [[Q(3), Y.ctrl], [1470, Y.ctrl], [1470, Y.regWrite], [540, Y.regWrite], [540, 310]], ends: ['MEM/WB', 'regfile'] },
  { id: 'resultSrc', name: 'ResultSrc', stage: 'WB', kind: 'ctrl', bits: 2, pts: [[1441, Y.ctrl], [1441, resultMux.y]], ends: ['MEM/WB', 'resultMux'] },
]
export const WIRE = Object.fromEntries(WIRES.map((w) => [w.id, w])) as Record<string, Wire>

// Junction dots: points where a wire branches off another.
export const JUNCTIONS: [number, number][] = [
  [146, Y.pc], [146, 340], [236, Y.pc4], [356, Y.instr], [356, Y.imm], [356, Y.rd], [356, Y.rs],
  [796, Y.pc], [790, outY(fwdB)], [804, inY(srcB, 1)], [950, Y.alu], [1000, Y.flush - 0], [326, Y.flush], [667, Y.flush], [308, Y.stall],
  [692, inY(fwdB, 1)], [700, inY(fwdB, 2)], [700, Y.result], [1156, Y.result], [1146, Y.alu], [1200, Y.alu],
  [1441, Y.ctrl], [821, Y.ctrl], [850, Y.ctrl], [930, Y.ctrl], [971, Y.ctrl], [1056, Y.ctrl], [1275, Y.ctrl], [1470, Y.ctrl],
]

/** Longest horizontal segment: where a value label goes. */
export function labelAnchor(w: Wire): [number, number] {
  let best: [number, number] = w.pts[0], len = -1
  for (let i = 1; i < w.pts.length; i++) {
    const [x0, y0] = w.pts[i - 1], [x1, y1] = w.pts[i]
    if (y0 === y1 && Math.abs(x1 - x0) > len) { len = Math.abs(x1 - x0); best = [(x0 + x1) / 2, y0] }
  }
  if (len < 0) { const [x0, y0] = w.pts[0], [x1, y1] = w.pts[w.pts.length - 1]; best = [(x0 + x1) / 2, (y0 + y1) / 2] }
  return best
}
