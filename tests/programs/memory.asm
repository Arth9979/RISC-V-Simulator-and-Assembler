# EXPECT x3=-124 x4=0x33 x5=0x3384 x6=0x1122 x8=0xfffefefe x9=-2 x10=-2 x11=-1 x13=-2 x20=0x11223384
# EXPECT x22=123 x23=123 mem[0x10000004]=0xfffefefe mem[0x10000008]=123
.data
d: .word 0x11223384, 0
.text
lui x1, 0x10000
lw x20, 0(x1)
lb x3, 0(x1)
lb x4, 1(x1)
lh x5, 0(x1)
lh x6, 2(x1)
addi x7, x0, -2
sb x7, 4(x1)
sb x7, 5(x1)
sh x7, 6(x1)
lw x8, 4(x1)
lb x9, 6(x1)
lh x10, 6(x1)
lb x11, 7(x1)
addi x2, x2, -8
sw x7, 0(x2)
lw x13, 0(x2)
addi x2, x2, 8
# word store / load through the data segment and the stack
addi x21, x0, 123
sw x21, 8(x1)
lw x22, 8(x1)
addi x2, x2, -8
sw x21, 0(x2)
lw x23, 0(x2)
addi x2, x2, 8
