# Instructions the old simulators decoded inconsistently or the old assembler could not produce.
# EXPECT x5=0xfffffff8 x6=3 x7=1 x8=0 x9=1 x10=1 x11=0xfffffffc x12=0xc0000000 x13=0xf x14=-2
# EXPECT x15=0x80000000 x16=0x40000000 x17=0xfffffff0 x18=0xffffffff x19=0x55555552 x20=2
# EXPECT x21=0x10000000 x22=-1 x23=0xfd x24=0xfffd x25=-3 x26=0x1234 x27=-128 x28=0x7f x29=0x10000000
# EXPECT x30=0 x31=0
.data
neg:   .word -1, -2
half:  .half -3, 0x1234
bytes: .byte 0x80, 0x7f
.align 2
ptr:   .word neg
.text
li x5, -8
li x6, 3
sltu x7, x6, x5         # unsigned: 3 < 0xfffffff8
slt x8, x6, x5          # signed: 3 < -8 is false
slti x9, x5, -7
sltiu x10, x6, 4
xori x11, x6, -1
slli x12, x6, 30
srli x13, x5, 28
srai x14, x5, 2
li x15, 0x80000000
mulh x16, x15, x15
mulhu x17, x5, x5
mulhsu x18, x5, x6
divu x19, x5, x6
remu x20, x5, x6
la x21, neg
lw x22, 0(x21)
lbu x23, 8(x21)
lhu x24, 8(x21)
lh x25, 8(x21)
lhu x26, 10(x21)
lb x27, 12(x21)
lbu x28, 13(x21)
lw x29, 16(x21)
bltu x6, x5, ok1        # taken
li x30, 99              # skipped
ok1:
bgeu x6, x5, bad        # not taken
call func
j end
bad:
li x30, 66
func:
auipc x31, 0            # x31 = address of func
ret
end:
la x4, func
sub x31, x31, x4
