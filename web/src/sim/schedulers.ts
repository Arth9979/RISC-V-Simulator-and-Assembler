// The kernel's scheduling policies (src/machine.hpp, SchedPolicy), as the web app names and explains them.
import type { Scheduler } from './types'

export const SCHEDULERS: { id: Scheduler; label: string; short: string; usesNice: boolean; preempts: boolean }[] = [
  { id: 'rr', label: 'Round-robin', short: 'RR', usesNice: false, preempts: true },
  { id: 'fcfs', label: 'First-come, first-served', short: 'FCFS', usesNice: false, preempts: false },
  { id: 'priority', label: 'Priority (nice)', short: 'Priority', usesNice: true, preempts: true },
  { id: 'cfs', label: 'Completely Fair (CFS)', short: 'CFS', usesNice: true, preempts: true },
]

export const schedulerInfo = (id: Scheduler) => SCHEDULERS.find((s) => s.id === id) ?? SCHEDULERS[0]

/** Linux's sched_prio_to_weight: the CFS weight of each nice value, -20 .. 19. */
const WEIGHTS = [
  88761, 71755, 56483, 46273, 36291, 29154, 23254, 18705, 14949, 11916,
  9548, 7620, 6100, 4904, 3906, 3121, 2501, 1991, 1586, 1277,
  1024, 820, 655, 526, 423, 335, 272, 215, 172, 137,
  110, 87, 70, 56, 45, 36, 29, 23, 18, 15,
]
export const niceWeight = (nice: number) => WEIGHTS[Math.min(19, Math.max(-20, Math.round(nice))) + 20]
