# Branch prediction: nested loops.
# The inner loop's branch is taken 3 times, then falls through. A 1-bit predictor
# mispredicts it twice per outer iteration (at the exit and again on re-entry);
# a 2-bit counter only once. Switch the predictor in Settings
# and compare the mispredictions in Analytics.
.text
        li   s0, 0              # total
        li   t0, 16             # outer iterations
outer:
        li   t1, 4              # inner iterations
inner:
        addi s0, s0, 1
        addi t1, t1, -1
        bnez t1, inner          # taken, taken, taken, not taken
        addi t0, t0, -1
        bnez t0, outer
        mv   a0, s0             # 64
        li   a7, 1              # print_int
        ecall
