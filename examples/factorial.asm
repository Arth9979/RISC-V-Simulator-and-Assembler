# Recursive factorial: shows calls, returns and the stack.
.text
main:
        li   a0, 6
        call fact               # a0 = 6! = 720
        li   a7, 1              # print_int
        ecall
        li   a7, 10
        ecall

# fact(n) = n <= 1 ? 1 : n * fact(n - 1)
fact:
        li   t0, 1
        ble  a0, t0, base
        addi sp, sp, -8
        sw   ra, 4(sp)
        sw   a0, 0(sp)
        addi a0, a0, -1
        call fact
        lw   t1, 0(sp)
        lw   ra, 4(sp)
        addi sp, sp, 8
        mul  a0, a0, t1
        ret
base:
        li   a0, 1
        ret
