# Branch prediction beyond one counter per branch: a branch that alternates,
# and a function called from two places. Run it with each predictor and
# compare the mispredictions in Analytics.
#
#   beqz t2, even  alternates taken / not taken. A 2-bit counter gets it wrong
#                  about half the time; gshare indexes its counters with the last
#                  few branch outcomes too, and learns the pattern.
#   ret            returns to a different place each time round. The BTB remembers
#                  only the last target, so it is always wrong; a return-address
#                  stack pushes the return address at each call and pops it at
#                  the ret, and is always right.
#
#   rvsim examples/predictors.asm --predictor 2bit                  (133 mispredictions)
#   rvsim examples/predictors.asm --predictor gshare --ras 8        (13)
.text
        li   s0, 0              # calls made
        li   s1, 0              # i
        li   s2, 64             # iterations
loop:
        andi t2, s1, 1
        beqz t2, even           # taken when i is even: T, N, T, N, ...
        call bump               # odd i: call from here...
        j    next
even:
        call bump               # ...even i: and from here
next:
        addi s1, s1, 1
        blt  s1, s2, loop
        mv   a0, s0             # 64
        li   a7, 1              # print_int
        ecall
        li   a7, 10             # exit
        ecall

bump:
        addi s0, s0, 1
        ret                     # back to whichever call came last
