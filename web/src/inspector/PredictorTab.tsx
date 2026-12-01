import { GitBranch } from 'lucide-react'
import { cn, EmptyState, Pill, td, th } from '../ui/primitives'
import { shortHex } from '../format'
import type { Cycle, PredictorState, Stats } from '../sim/types'

const STATE_NAME = ['Strongly not taken', 'Weakly not taken', 'Weakly taken', 'Strongly taken']
const STATE_CLASS = [
  'bg-slate-200 text-slate-700',
  'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200',
  'bg-green-100 text-green-800 ring-1 ring-inset ring-green-200',
  'bg-green-600 text-white',
]

interface Props {
  predictor: PredictorState
  stats: Stats
  cycle: Cycle | null
  pipelined: boolean
}

export function PredictorTab({ predictor, stats, cycle, pipelined }: Props) {
  if (!pipelined)
    return (
      <EmptyState icon={GitBranch} title="No branch predictor in the single-cycle CPU">
        Every instruction completes before the next is fetched, so there is nothing to predict.
      </EmptyState>
    )
  const control = stats.branches + stats.jumps
  const correct = control - stats.mispredictions
  const accuracy = control ? correct / control : 0
  const mode = predictor.kind === '2bit' ? '2-bit BTB' : predictor.kind === '1bit' ? '1-bit BTB' : 'Static not-taken'
  const used = predictor.entries.filter((e) => e.valid).length
  const active = cycle?.bp

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-slate-200 px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-2xs font-medium tracking-wide text-slate-500 uppercase">Mode</span>
          <Pill tone="blue">{mode}</Pill>
        </div>
        {predictor.kind !== 'static' && (
          <div className="flex items-center gap-2">
            <span className="text-2xs font-medium tracking-wide text-slate-500 uppercase">BTB</span>
            <span className="num text-xs">{predictor.entries.length} entries · {used} in use · direct-mapped</span>
          </div>
        )}
        <div className="flex min-w-56 flex-1 items-center gap-3">
          <span className="text-2xs font-medium tracking-wide text-slate-500 uppercase">Accuracy</span>
          <div className="flex h-1.5 max-w-48 flex-1 overflow-hidden rounded-full bg-slate-100">
            {control > 0 && (
              <>
                <div className="bg-green-500" style={{ width: `${accuracy * 100}%` }} />
                <div className="bg-red-500" style={{ width: `${(1 - accuracy) * 100}%` }} />
              </>
            )}
          </div>
          <span className="num text-xs font-semibold">{control ? `${(accuracy * 100).toFixed(1)}%` : '–'}</span>
          <span className="num text-2xs text-slate-500">{correct.toLocaleString()} / {control.toLocaleString()} correct</span>
        </div>
      </div>

      {predictor.kind === 'static' ? (
        <EmptyState icon={GitBranch} title="Static prediction">
          Every branch is predicted not taken and jumps are always redirected in EX, so there is no table to show.
          Switch to a 1-bit or 2-bit predictor in Settings.
        </EmptyState>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto scroll-thin">
          <table className="w-full border-separate border-spacing-0">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className={cn(th, 'w-14 text-right')}>Index</th>
                <th className={th}>Valid</th>
                <th className={th}>Tag (PC)</th>
                <th className={th}>Target</th>
                <th className={th}>Counter</th>
                <th className={th}>Prediction</th>
                <th className={cn(th, 'w-32')}>This cycle</th>
              </tr>
            </thead>
            <tbody>
              {predictor.entries.map((e, i) => {
                const isActive = active?.index === i
                const outcome = isActive
                  ? active!.mispredicted ? { tone: 'red' as const, text: 'MISPREDICT' }
                  : active!.hit ? { tone: 'green' as const, text: 'HIT' }
                  : { tone: 'slate' as const, text: 'MISS' }
                  : null
                const counter = predictor.kind === '2bit' ? e.counter : e.counter ? 3 : 0
                return (
                  <tr key={`${i}-${isActive ? cycle!.cycle : 0}`}
                      className={cn(isActive && (active!.mispredicted ? 'flash-bad' : 'flash-read'), !e.valid && 'text-slate-400')}>
                    <td className={cn(td, 'num text-right text-slate-500')}>{i}</td>
                    <td className={td}>{e.valid ? <span className="text-slate-700">yes</span> : 'no'}</td>
                    <td className={cn(td, 'num')}>{e.valid ? shortHex(e.pc) : '–'}</td>
                    <td className={cn(td, 'num')}>{e.valid ? shortHex(e.target) : '–'}</td>
                    <td className={td}>
                      {e.valid && (predictor.kind === '2bit' ? (
                        <span className={cn('num inline-flex h-[18px] items-center gap-1.5 rounded px-1.5 text-2xs font-semibold', STATE_CLASS[counter])}
                              title={STATE_NAME[counter]}>
                          {counter.toString(2).padStart(2, '0')}
                          <span className="font-medium">{STATE_NAME[counter]}</span>
                        </span>
                      ) : (
                        <span className={cn('num inline-flex h-[18px] items-center rounded px-1.5 text-2xs font-semibold', STATE_CLASS[counter])}>
                          {e.counter ? '1' : '0'}
                        </span>
                      ))}
                    </td>
                    <td className={td}>
                      {e.valid && (counter >= 2
                        ? <span className="font-medium text-green-700">Taken</span>
                        : <span className="text-slate-600">Not taken</span>)}
                    </td>
                    <td className={td}>
                      {outcome && (
                        <span className="inline-flex items-center gap-1.5">
                          <Pill tone={outcome.tone}>{outcome.text}</Pill>
                          <span className="text-2xs text-slate-500">{active!.taken ? 'taken' : 'not taken'}</span>
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
