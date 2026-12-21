# Interactive process: does a little work, prints a line,
# then sleeps as if waiting for the user.
# Its waiting time shows how quickly each scheduler gives it the CPU back after it wakes.
.text
        li   s0, 1              # line number
        li   s1, 6              # lines to print
loop:
        mv   a0, s0
        li   a7, 1              # print_int(a0)
        ecall
        li   a0, 10
        li   a7, 11             # print_char('\n')
        ecall
        li   a0, 350
        li   a7, 32             # sleep(350 cycles)
        ecall
        addi s0, s0, 1
        ble  s0, s1, loop
        li   a0, 0
        li   a7, 93             # exit(0)
        ecall
