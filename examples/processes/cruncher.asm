# CPU-bound process: adds up 1 .. 2000 the slow way
# and exits with the low 11 bits of the sum (104).
# It never sleeps, so the scheduler is the only thing that takes the CPU away from it.
.text
        li   t0, 0              # sum
        li   t1, 2000           # counter
loop:
        add  t0, t0, t1
        addi t1, t1, -1
        bnez t1, loop
        andi a0, t0, 0x7ff      # 2001000 & 0x7ff = 104
        li   a7, 93             # exit(a0)
        ecall
