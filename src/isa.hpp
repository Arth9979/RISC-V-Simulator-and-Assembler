// RV32IM + Zicsr and the machine-mode instructions (mret, wfi): the single definition of every instruction's encoding and semantics.
// The assembler encodes with it, both CPU models decode and execute with it, and the disassembler
// prints with it, so they cannot disagree about what an instruction means.
#pragma once

#include <cstdint>
#include <string>

namespace rv {

enum class Op : uint8_t {
    Illegal,
    Lui, Auipc, Jal, Jalr,
    Beq, Bne, Blt, Bge, Bltu, Bgeu,
    Lb, Lh, Lw, Lbu, Lhu,
    Sb, Sh, Sw,
    Addi, Slti, Sltiu, Xori, Ori, Andi, Slli, Srli, Srai,
    Add, Sub, Sll, Slt, Sltu, Xor, Srl, Sra, Or, And,
    Mul, Mulh, Mulhsu, Mulhu, Div, Divu, Rem, Remu,
    Fence, Ecall, Ebreak,
    Csrrw, Csrrs, Csrrc, Csrrwi, Csrrsi, Csrrci,
    Mret, Wfi,
    Count_
};

// Operand layout, as written in assembly and as encoded.
enum class Format : uint8_t {
    R,       // op rd, rs1, rs2
    I,       // op rd, rs1, imm12
    Shift,   // op rd, rs1, shamt
    Load,    // op rd, imm(rs1)
    S,       // op rs2, imm(rs1)
    B,       // op rs1, rs2, target
    U,       // op rd, imm20
    J,       // op rd, target
    Jalr,    // jalr rd, imm(rs1)
    Csr,     // op rd, csr, rs1      (the CSR number is kept in Inst::imm)
    CsrI,    // op rd, csr, uimm5    (the 5-bit immediate travels in Inst::rs1)
    None,    // ecall, ebreak, fence, mret, wfi
};

// What an instruction does, for statistics and for the pipeline's control logic.
enum class Kind : uint8_t { Alu, Load, Store, Branch, Jump, System, Illegal };

struct OpInfo {
    const char *name;
    Format format;
    Kind kind;
    uint8_t opcode;
    uint8_t funct3;
    uint8_t funct7;
};

const OpInfo &info(Op op);
inline const char *mnemonic(Op op) { return info(op).name; }
Op opFromName(const std::string &name);  // Op::Illegal if unknown

struct Inst {
    Op op = Op::Illegal;
    uint8_t rd = 0, rs1 = 0, rs2 = 0;
    int32_t imm = 0;     // sign-extended; for U-type already shifted left by 12
    uint32_t raw = 0;
};

Inst decode(uint32_t word);

bool readsRs1(Op op);
bool readsRs2(Op op);
bool writesRd(Op op);
inline Kind kindOf(Op op) { return info(op).kind; }

// Width in bytes of a load or store (0 for anything else) and whether a load sign-extends.
unsigned accessSize(Op op);
uint32_t extendLoad(Op op, uint32_t raw);

// Result of the execute stage. For loads and stores `addr` is the effective address; `value` is the
// ALU result, the link address of a jump, or the upper immediate.
struct ExecResult {
    uint32_t value = 0;
    uint32_t addr = 0;
    uint32_t nextPc = 0;    // address of the next instruction in program order
    bool taken = false;     // conditional branch outcome (always true for jumps)
};

// rs1v / rs2v are the operand register values.
ExecResult execute(const Inst &in, uint32_t pc, uint32_t rs1v, uint32_t rs2v);

// ---- control signals of the pipelined datapath (shown by the web app's datapath view)
// The datapath this describes: the ALU's first operand is rs1, the pc (auipc) or zero (lui); its second
// is rs2 or the immediate. Branches compare in the ALU and take their target from a separate pc + imm
// adder, as does jal; jalr's target comes from the ALU. Jumps write back pc + 4.
enum class SrcA : uint8_t { Rs1, Pc, Zero };
enum class SrcB : uint8_t { Rs2, Imm };
enum class ResultSrc : uint8_t { Alu, Mem, PcPlus4, Csr };

struct Control {
    bool regWrite = false, memRead = false, memWrite = false, branch = false, jump = false;
    SrcA srcA = SrcA::Rs1;
    SrcB srcB = SrcB::Rs2;
    ResultSrc result = ResultSrc::Alu;
    const char *aluOp = "";      // "ADD", "SUB", ...; empty when the ALU is not used
};

Control control(Op op);
const char *srcAName(SrcA s);
const char *srcBName(SrcB s);
const char *resultSrcName(ResultSrc r);
// What the ALU itself outputs for this instruction (for a branch: the comparison it performs).
uint32_t aluOutput(const Inst &in, uint32_t pc, uint32_t a, uint32_t b);

// Encode an instruction; operands that the format does not use are ignored. The caller checks ranges
// (see immFits) - out-of-range immediates are silently truncated here.
uint32_t encode(Op op, unsigned rd, unsigned rs1, unsigned rs2, int32_t imm);
bool immFits(Op op, int64_t imm);   // the immediate is representable (and aligned, for branches / jumps)

// Disassembly in assembler syntax. Branch and jump targets are printed as absolute addresses when
// `pc` is given, which this assembler accepts back.
std::string disassemble(const Inst &in, uint32_t pc, bool abiNames = false);
std::string regName(unsigned r, bool abiNames = false);

// Control and status registers this machine implements (machine mode, plus the user-level counters).
namespace csr {
const unsigned SATP = 0x180;
const unsigned MSTATUS = 0x300, MISA = 0x301, MIE = 0x304, MTVEC = 0x305;
const unsigned MSCRATCH = 0x340, MEPC = 0x341, MCAUSE = 0x342, MTVAL = 0x343, MIP = 0x344;
const unsigned MCYCLE = 0xB00, MINSTRET = 0xB02, MCYCLEH = 0xB80, MINSTRETH = 0xB82;
const unsigned CYCLE = 0xC00, TIME = 0xC01, INSTRET = 0xC02, CYCLEH = 0xC80, TIMEH = 0xC81, INSTRETH = 0xC82;
const unsigned MVENDORID = 0xF11, MARCHID = 0xF12, MIMPID = 0xF13, MHARTID = 0xF14;
}
std::string csrName(unsigned csr);              // "mstatus", or "0x7c0" for one without a name
int csrNumber(const std::string &name);         // -1 if unknown

}  // namespace rv
