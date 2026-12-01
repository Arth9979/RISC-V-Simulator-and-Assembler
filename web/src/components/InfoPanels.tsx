import { shortHex } from '../format'
import type { MachineState, PredictorState, VmDetail } from '../sim/types'

const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + '%' : '-')

export function StatsPanel({ state }: { state: MachineState }) {
  const s = state.stats
  const control = s.branches + s.jumps
  const rows: [string, string | number, string?][] = [
    ['Cycles', s.cycles],
    ['Instructions retired', s.instructions],
    ['CPI', s.instructions ? s.cpi.toFixed(3) : '-', 'cycles per instruction'],
    ['ALU', s.alu],
    ['Loads / stores', `${s.loads} / ${s.stores}`],
    ['Branches (taken)', `${s.branches} (${s.branchesTaken})`],
    ['Jumps', s.jumps],
    ['System (ecall, ebreak)', s.system],
    ['Data hazard stalls', `${s.dataStallCycles} cycles`],
    ['Mispredictions', `${s.mispredictions} of ${control} (${pct(s.mispredictions, control)})`],
    ['Cycles lost to mispredictions', s.controlStallCycles],
  ]
  if (state.vm) {
    const v = state.vm
    rows.push(
      ['Memory accesses', v.accesses],
      ['Page faults', `${v.pageFaults} (${pct(v.pageFaults, v.accesses)})`],
      ['TLB hit rate', pct(v.tlbHits, v.tlbHits + v.tlbMisses)],
      ['Evictions / write-backs', `${v.evictions} / ${v.writebacks}`],
      ['Cycles frozen by the kernel', s.vmStallCycles],
      ['Context switches', s.contextSwitches],
    )
  }
  return (
    <table className="kv">
      <tbody>
        {rows.map(([k, v, title]) => (
          <tr key={k} title={title}>
            <th scope="row">{k}</th>
            <td className="num">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const COUNTER_NAMES = ['strongly not taken', 'weakly not taken', 'weakly taken', 'strongly taken']

export function PredictorPanel({ predictor }: { predictor: PredictorState }) {
  if (predictor.kind === 'static') return <p className="muted">Static prediction: every branch is predicted not taken.</p>
  const used = predictor.entries.filter((e) => e.valid).length
  return (
    <div>
      <p className="muted">
        {predictor.entries.length}-entry branch target buffer, {predictor.kind === '2bit' ? '2-bit saturating counters' : '1-bit history'}; {used} in use.
      </p>
      <table className="grid-table">
        <thead>
          <tr><th>#</th><th>branch pc</th><th>target</th><th>prediction</th></tr>
        </thead>
        <tbody>
          {predictor.entries.map((e, i) => (
            <tr key={i} className={e.valid ? '' : 'dim'}>
              <td>{i}</td>
              <td className="num">{e.valid ? shortHex(e.pc) : ''}</td>
              <td className="num">{e.valid ? shortHex(e.target) : ''}</td>
              <td>
                {e.valid && (predictor.kind === '2bit'
                  ? `${e.counter >= 2 ? 'taken' : 'not taken'} (${COUNTER_NAMES[e.counter]})`
                  : e.counter ? 'taken' : 'not taken')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function VmPanel({ vm, enabled, exited }: { vm: VmDetail | null; enabled: boolean; exited: boolean }) {
  if (!enabled) return <p className="muted">Virtual memory is off: memory is ideal. Turn it on in Settings to see paging.</p>
  if (!vm) return <p className="muted">Step or run the program.</p>
  const regionOf = (pid: number, vpn: number) => {
    const p = vm.processes.find((q) => q.pid === pid)
    const addr = vpn * vm.pageSize
    return p?.regions.find((r) => addr >= r.start && addr < r.end)?.name ?? ''
  }
  return (
    <div className="vm">
      {exited && (
        <p className="note">
          The program has exited, so the kernel released its frames and TLB entries. The page table below is as it was
          at exit. Step through the program to watch paging as it happens.
        </p>
      )}
      <h3>Physical frames</h3>
      <div className="frames">
        {vm.frames.map((f, i) => (
          <div key={i} className={`frame${f.allocated ? ` region-${regionOf(f.pid!, f.vpn!)}` : ' free'}`}
               title={f.allocated ? `frame ${i}: pid ${f.pid}, page ${shortHex(f.vpn! * vm.pageSize)}` : `frame ${i}: free`}>
            <span className="frame-no">{i}</span>
            {f.allocated ? (
              <>
                <span>{regionOf(f.pid!, f.vpn!) || 'page'}</span>
                <span className="num">{shortHex(f.vpn! * vm.pageSize)}</span>
                <span className="flags">{f.dirty ? 'D' : ''}{f.referenced ? 'R' : ''}{vm.processes.length > 1 ? ` p${f.pid}` : ''}</span>
              </>
            ) : <span className="muted">free</span>}
          </div>
        ))}
      </div>
      {vm.tlb.length > 0 && (
        <>
          <h3>TLB</h3>
          <table className="grid-table">
            <thead><tr><th>#</th><th>pid</th><th>page</th><th>frame</th></tr></thead>
            <tbody>
              {vm.tlb.map((e, i) => (
                <tr key={i} className={e.valid ? '' : 'dim'}>
                  <td>{i}</td><td>{e.valid ? e.pid : ''}</td>
                  <td className="num">{e.valid ? shortHex(e.vpn! * vm.pageSize) : ''}</td>
                  <td>{e.valid ? e.frame : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {vm.processes.map((p) => (
        <div key={p.pid}>
          <h3>Page table{vm.processes.length > 1 ? ` of pid ${p.pid}` : ''}</h3>
          <table className="grid-table">
            <thead><tr><th>page</th><th>region</th><th>resident</th><th>frame</th><th>dirty</th></tr></thead>
            <tbody>
              {p.pages.slice(0, 64).map((e) => (
                <tr key={e.vpn} className={e.present ? '' : 'dim'}>
                  <td className="num">{shortHex(e.vpn * vm.pageSize)}</td>
                  <td>{regionOf(p.pid, e.vpn)}</td>
                  <td>{e.present ? 'yes' : 'no'}</td>
                  <td>{e.present ? e.frame : ''}</td>
                  <td>{e.present && e.dirty ? 'yes' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {p.pages.length > 64 && <p className="muted">{p.pages.length - 64} more pages not shown</p>}
        </div>
      ))}
    </div>
  )
}

export function ConsolePanel({ state }: { state: MachineState | null }) {
  const procs = state?.processes ?? []
  return (
    <div className="console">
      {procs.map((p) => (
        <div key={p.pid}>
          {procs.length > 1 && <div className="muted">pid {p.pid} ({p.name})</div>}
          <pre>{p.console || <span className="muted">(no output)</span>}</pre>
          {p.state === 'terminated' && (
            <div className={p.reason === 'exit' ? 'exit-ok' : 'exit-bad'}>
              {p.reason === 'exit' ? `exited with code ${p.exitCode}` : `killed: ${p.reason}`}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

export function EventsPanel({ events, total }: { events: string[]; total: number }) {
  if (events.length === 0) return <p className="muted">No kernel events yet (traps, page faults, exits, context switches).</p>
  return (
    <div>
      {total > events.length && <p className="muted">Showing the first {events.length} of {total} events.</p>}
      <ol className="events">
        {events.map((e, i) => <li key={i}>{e}</li>)}
      </ol>
    </div>
  )
}
