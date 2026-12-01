# sbrk(2000), fill 500 words with i*i through the demand-paged heap, then sum them.
# EXPECT x8=0x10000000 x9=41541750
.text
addi a0, zero, 2000
addi a7, zero, 9          # sbrk
ecall
add s0, a0, zero          # s0 = base of the block
addi t0, zero, 0
addi t1, zero, 500
fill:
mul t2, t0, t0
add t3, t0, t0
add t3, t3, t3
add t4, s0, t3
sw t2, 0(t4)
addi t0, t0, 1
blt t0, t1, fill
addi t0, zero, 0
addi s1, zero, 0
sumloop:
add t3, t0, t0
add t3, t3, t3
add t4, s0, t3
lw t2, 0(t4)
add s1, s1, t2
addi t0, t0, 1
blt t0, t1, sumloop
addi a7, zero, 10
ecall
