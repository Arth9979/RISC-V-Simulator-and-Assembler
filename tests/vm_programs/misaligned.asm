# KILLED load address misaligned
# EXPECT x8=3
.data
w: .word 1
.text
addi s0, zero, 3
lui t0, 0x10000
lw t1, 1(t0)
addi s0, zero, 4
