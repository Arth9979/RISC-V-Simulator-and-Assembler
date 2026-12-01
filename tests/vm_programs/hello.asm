# CONSOLE hi42
.data
msg: .asciiz "hi"
.text
lui s0, 0x10000
addi a0, s0, 0
addi a7, zero, 4          # print_string
ecall
addi a0, zero, 42
addi a7, zero, 1          # print_int
ecall
addi a7, zero, 10         # exit
ecall
