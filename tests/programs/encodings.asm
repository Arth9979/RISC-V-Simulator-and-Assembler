# Checked word-for-word against the reference encoder in run_tests.py.
.text
start: add x1, x2, x3
sub x4, x5, x6
and x7, x8, x9
or x10, x11, x12
xor x13, x14, x15
sll x16, x17, x18
srl x19, x20, x21
sra x22, x23, x24
slt x25, x26, x27
mul x28, x29, x30
div x31, x1, x2
rem x3, x4, x5
addi x6, x7, -1
addi x8, x9, 2047
addi x10, x11, -2048
andi x12, x13, 0xff
ori x14, x15, 10
lb x16, -4(x17)
lh x18, 6(x19)
lw x20, 2044(x21)
jalr x22, x23, 8
jalr x31, 0(x1)
jalr x5, -4(x6)
sb x24, -8(x25)
sh x26, 10(x27)
sw x28, 100(x29)
back: beq x1, x2, back
bne x3, x4, fwd       # a colon in a comment: fwd
blt x5, x6, start
bge x7, x8, fwd
lui x9, 0x12345
lui x10, 1048575
auipc x11, 0x1
jal x1, fwd
jal x2, start
fwd: addi x0, x0, 0
