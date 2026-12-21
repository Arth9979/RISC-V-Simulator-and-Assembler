# Machine mode: this program owns the machine. Run it with --bare.
#
# It starts in machine mode at address 0, installs a trap handler (mtvec), starts the timer, and drops to
# user mode with mret. The user code cannot reach the console device, so it asks with ecall, and the
# handler prints for it. Every 200 cycles the timer interrupts the user code; the handler counts the tick,
# sets the next deadline and returns to exactly where the user code was.
#
#   rvsim examples/machine-mode.asm --bare
.equ CONSOLE,  0x03000000      # a byte stored here is printed
.equ HALT,     0x03000004      # a word stored here stops the machine with that exit code
.equ MTIMECMP, 0x02004000      # the timer interrupt is pending while mtime >= mtimecmp
.equ MTIME,    0x0200BFF8      # cycles since reset
.equ INTERVAL, 200

.text
# ---------------------------------------------------------------- boot, in machine mode
        la    t0, trap
        csrw  mtvec, t0             # every trap and interrupt jumps here
        la    t0, frame
        csrw  mscratch, t0          # where the handler saves the user's registers
        li    t0, MTIMECMP
        sw    zero, 4(t0)           # high word of the deadline (it resets to all ones)
        li    t1, MTIME
        lw    t1, 0(t1)
        addi  t1, t1, INTERVAL
        sw    t1, 0(t0)             # first deadline: now + INTERVAL
        li    t0, 0x80
        csrw  mie, t0               # mie.MTIE: let the timer interrupt
        csrs  mstatus, t0           # mstatus.MPIE: interrupts on once mret runs (MPP = 0: user mode)
        la    t0, user
        csrw  mepc, t0
        mret                        # to user mode, at `user`

# ---------------------------------------------------------------- user mode
user:
        la    a0, hello
        li    a7, 4                 # print_string
        ecall
        li    s0, 0                 # sum
        li    s1, 1                 # i
        li    s2, 400
sum:    add   s0, s0, s1
        addi  s1, s1, 1
        ble   s1, s2, sum
        la    a0, result
        li    a7, 4
        ecall
        mv    a0, s0                # 80200
        li    a7, 1                 # print_int
        ecall
        li    a7, 10                # exit
        ecall
        j     user                  # not reached

# ---------------------------------------------------------------- trap handler, in machine mode
trap:   csrrw t6, mscratch, t6      # t6 = frame, mscratch = the user's t6
        sw    t0, 0(t6)
        sw    t1, 4(t6)
        sw    t2, 8(t6)
        sw    a0, 12(t6)
        sw    ra, 16(t6)
        csrr  t0, mscratch
        sw    t0, 20(t6)            # the user's t6
        csrw  mscratch, t6
        csrr  t0, mcause
        bltz  t0, interrupt         # the top bit marks an interrupt
        li    t1, 8                 # ecall from user mode
        bne   t0, t1, fault
        csrr  t1, mepc
        addi  t1, t1, 4             # return after the ecall
        csrw  mepc, t1
        li    t1, 1
        beq   a7, t1, sys_int
        li    t1, 4
        beq   a7, t1, sys_string
        li    t1, 10
        beq   a7, t1, sys_exit
        j     fault

interrupt:                          # the timer: count it, set the next deadline
        la    t0, ticks
        lw    t1, 0(t0)
        addi  t1, t1, 1
        sw    t1, 0(t0)
        li    t0, MTIME
        lw    t1, 0(t0)
        addi  t1, t1, INTERVAL
        li    t0, MTIMECMP
        sw    t1, 0(t0)
        j     restore

sys_string:                         # a0: address of a NUL-terminated string
        li    t1, CONSOLE
str_next:
        lbu   t0, 0(a0)
        beqz  t0, restore
        sb    t0, 0(t1)
        addi  a0, a0, 1
        j     str_next

sys_int:                            # a0: a signed integer
        call  put_int
        j     restore

sys_exit:
        la    a0, ticked
        call  put_string
        la    t0, ticks
        lw    a0, 0(t0)
        call  put_int
        li    t0, HALT
        sw    zero, 0(t0)           # exit code 0: the machine stops here

fault:                              # anything else: report mcause and stop with exit code 1
        la    a0, oops
        call  put_string
        csrr  a0, mcause
        call  put_int
        li    t0, HALT
        li    t1, 1
        sw    t1, 0(t0)

restore:
        lw    t0, 0(t6)
        lw    t1, 4(t6)
        lw    t2, 8(t6)
        lw    a0, 12(t6)
        lw    ra, 16(t6)
        lw    t6, 20(t6)
        mret                        # back to mepc, in the mode the trap came from

# put_string(a0), put_int(a0): print through the console device (handler only: uses t0-t2, a0)
put_string:
        li    t1, CONSOLE
put_next:
        lbu   t0, 0(a0)
        beqz  t0, put_done
        sb    t0, 0(t1)
        addi  a0, a0, 1
        j     put_next
put_done:
        ret

put_int:
        li    t1, CONSOLE
        bgez  a0, int_digits
        li    t0, '-'
        sb    t0, 0(t1)
        neg   a0, a0
int_digits:
        la    t2, digits_end        # digits are produced last first
int_digit:
        addi  t2, t2, -1
        li    t0, 10
        remu  t1, a0, t0
        addi  t1, t1, '0'
        sb    t1, 0(t2)
        divu  a0, a0, t0
        bnez  a0, int_digit
        li    t1, CONSOLE
int_out:
        lbu   t0, 0(t2)
        sb    t0, 0(t1)
        addi  t2, t2, 1
        la    t0, digits_end
        bne   t2, t0, int_out
        ret

.data
frame:      .space 24
ticks:      .word 0
digits:     .space 12
digits_end:
hello:      .asciz "user mode: summing 1..400\n"
result:     .asciz "sum = "
ticked:     .asciz "\ntimer interrupts: "
oops:       .asciz "\nunexpected trap, mcause "
