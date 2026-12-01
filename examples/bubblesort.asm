# Bubble sort of a 10-element array in the data segment (watch it in the memory view).
.data
array:  .word 9, 3, 7, 1, 10, 4, 8, 2, 6, 5
.equ    N, 10
.text
main:
        la   s0, array
        li   s1, N - 1          # passes
outer:
        mv   t0, s0             # p = array
        mv   t1, s1             # comparisons this pass
inner:
        lw   t2, 0(t0)
        lw   t3, 4(t0)          # load-use with the branch below
        ble  t2, t3, noswap
        sw   t3, 0(t0)
        sw   t2, 4(t0)
noswap:
        addi t0, t0, 4
        addi t1, t1, -1
        bnez t1, inner
        addi s1, s1, -1
        bnez s1, outer
