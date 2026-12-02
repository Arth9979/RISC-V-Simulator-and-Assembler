# Process A: counts a private word up from 1000 and exits with the final value (1300).
.data
value:  .word 1000
.text
        la   s0, value
        li   s1, 300
loop:
        lw   t0, 0(s0)
        addi t0, t0, 1
        sw   t0, 0(s0)
        addi s1, s1, -1
        bnez s1, loop
        lw   a0, 0(s0)
        li   a7, 93             # exit(a0)
        ecall
