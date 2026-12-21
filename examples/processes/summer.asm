# Process B: the same virtual addresses as process A, but its own pages.
# Sums 1..200 (20100).
.data
value:  .word 0
.text
        la   s0, value
        li   t1, 1
        li   t2, 200
loop:
        lw   t0, 0(s0)
        add  t0, t0, t1
        sw   t0, 0(s0)
        addi t1, t1, 1
        ble  t1, t2, loop
        lw   a0, 0(s0)
        li   a7, 1              # print_int
        ecall
