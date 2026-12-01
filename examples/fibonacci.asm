# Fibonacci numbers: fills `fib` with F(0)..F(19), then prints F(19).
.data
fib:    .space 80               # 20 words
.text
main:
        la   t0, fib            # t0 = &fib[0]
        li   t1, 0              # F(0)
        li   t2, 1              # F(1)
        li   t3, 20             # count
loop:
        sw   t1, 0(t0)
        add  t4, t1, t2         # next = a + b
        mv   t1, t2
        mv   t2, t4
        addi t0, t0, 4
        addi t3, t3, -1
        bnez t3, loop

        lw   a0, -4(t0)         # F(19) = 4181
        li   a7, 1              # print_int
        ecall
        li   a7, 10             # exit
        ecall
