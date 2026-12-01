import { ABI, shortHex } from '../format'
import { STAGES, type Cycle, type StageName } from '../sim/types'

const STAGE_TITLES: Record<StageName, string> = {
  IF: 'Fetch',
  ID: 'Decode',
  EX: 'Execute',
  MEM: 'Memory',
  WB: 'Write back',
}

interface Props {
  cycle: Cycle | null
  history: Cycle[]
  singleCycle: boolean
}

export function PipelinePanel({ cycle, history, singleCycle }: Props) {
  if (!cycle) return <p className="muted">Step or run the program to see the pipeline.</p>
  if (singleCycle) {
    const s = cycle.stages.WB.valid ? cycle.stages.WB : cycle.stages.IF
    return (
      <div className="single-cycle">
        <div className="stage-card">
          <div className="stage-name">Executed in cycle {cycle.cycle}</div>
          {s.valid ? (
            <>
              <code className="stage-text">{s.text ?? s.trap}</code>
              <span className="stage-pc">{shortHex(s.pc!)}</span>
              {s.trap && <span className="badge trap">{s.trap}</span>}
            </>
          ) : <span className="muted">-</span>}
        </div>
        <Events cycle={cycle} />
      </div>
    )
  }
  return (
    <div className="pipeline">
      <div className="stages">
        {STAGES.map((st) => {
          const s = cycle.stages[st]
          const squashed = cycle.flushed && (st === 'IF' || st === 'ID')
          const held = cycle.stalled && st === 'ID'
          return (
            <div key={st} className={`stage-card stage-${st}${s.valid ? '' : ' empty'}${squashed ? ' squashed' : ''}`}>
              <div className="stage-name">
                {st} <span className="muted">{STAGE_TITLES[st]}</span>
              </div>
              {s.valid ? (
                <>
                  <code className="stage-text">{s.text ?? s.trap}</code>
                  <span className="stage-pc">{shortHex(s.pc!)}</span>
                </>
              ) : (
                <span className="muted bubble">bubble</span>
              )}
              <div className="badges">
                {held && <span className="badge stall">stalled</span>}
                {squashed && s.valid && <span className="badge flush">squashed</span>}
                {s.mispredicted && <span className="badge flush">mispredicted</span>}
                {s.trap && <span className="badge trap">{s.trap}</span>}
              </div>
            </div>
          )
        })}
      </div>
      {cycle.forwards.length > 0 && (
        <ul className="forwards">
          {cycle.forwards.map((f, i) => (
            <li key={i}>
              forward <code>x{f.reg} ({ABI[f.reg]})</code> = <code>{f.value | 0}</code> from {f.from === 'MEM' ? 'EX/MEM' : 'MEM/WB'} to {f.to}
            </li>
          ))}
        </ul>
      )}
      <Events cycle={cycle} />
      <Diagram history={history} />
    </div>
  )
}

function Events({ cycle }: { cycle: Cycle }) {
  if (cycle.events.length === 0) return null
  return (
    <ul className="cycle-events">
      {cycle.events.map((e, i) => <li key={i}>{e}</li>)}
    </ul>
  )
}

// Rows: instructions in fetch order; columns: cycles; cells: the stage the instruction was in.
function Diagram({ history }: { history: Cycle[] }) {
  const cycles = history.slice(-20)
  if (cycles.length < 2) return null
  const rows = new Map<number, { text: string; pc: number }>()
  for (const c of cycles)
    for (const st of STAGES) {
      const s = c.stages[st]
      if (s.valid && s.seq !== undefined && !rows.has(s.seq)) rows.set(s.seq, { text: s.text ?? s.trap ?? '', pc: s.pc! })
    }
  const seqs = [...rows.keys()].sort((a, b) => a - b).slice(-14)
  return (
    <div className="diagram-wrap">
      <table className="diagram">
        <thead>
          <tr>
            <th>instruction</th>
            {cycles.map((c) => <th key={c.cycle}>{c.cycle}</th>)}
          </tr>
        </thead>
        <tbody>
          {seqs.map((seq) => (
            <tr key={seq}>
              <td className="diagram-inst"><code>{rows.get(seq)!.text}</code></td>
              {cycles.map((c) => {
                const st = STAGES.find((s) => c.stages[s].valid && c.stages[s].seq === seq)
                const squashed = st && c.flushed && (st === 'IF' || st === 'ID')
                const held = st === 'ID' && c.stalled
                return (
                  <td key={c.cycle} className={st ? `cell stage-${st}${squashed ? ' squashed' : ''}${held ? ' held' : ''}` : 'cell'}>
                    {st ?? ''}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
