# System calls: printing and allocating heap memory with sbrk.
.data
hello:  .string "Hello from RISC-V! sum = "
.text
        la   a0, hello
        li   a7, 4              # print_string
        ecall

        li   a0, 400            # sbrk(400): room for 100 words
        li   a7, 9
        ecall
        mv   s0, a0             # s0 = start of the block

        li   t0, 0              # fill block[i] = i, summing as we go
        li   t1, 100
        li   s1, 0
fill:
        slli t2, t0, 2
        add  t2, s0, t2
        sw   t0, 0(t2)
        add  s1, s1, t0
        addi t0, t0, 1
        blt  t0, t1, fill

        mv   a0, s1             # 4950
        li   a7, 1              # print_int
        ecall
        li   a0, '\n'
        li   a7, 11             # print_char
        ecall
        li   a0, 0
        li   a7, 93             # exit(0)
        ecall
