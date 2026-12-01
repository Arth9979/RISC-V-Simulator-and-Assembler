import { DEFAULT_OPTIONS, type Options } from '../sim/types'

interface Props {
  options: Options
  onChange: (o: Options) => void
}

export function SettingsPanel({ options: o, onChange }: Props) {
  const set = <K extends keyof Options>(k: K, v: Options[K]) => onChange({ ...o, [k]: v })
  const num = (k: keyof Options, label: string, min: number, max: number, hint?: string) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" min={min} max={max} value={o[k] as number} title={hint}
             onChange={(e) => {
               const v = Number(e.target.value)
               if (Number.isFinite(v)) set(k, Math.min(max, Math.max(min, Math.round(v))) as Options[typeof k])
             }} />
    </label>
  )
  return (
    <div className="settings">
      <fieldset>
        <legend>CPU</legend>
        <label className="field">
          <span>Model</span>
          <select value={o.model} onChange={(e) => set('model', e.target.value as Options['model'])}>
            <option value="pipelined">5-stage pipeline</option>
            <option value="single-cycle">single-cycle</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={o.forwarding} disabled={o.model !== 'pipelined'}
                 onChange={(e) => set('forwarding', e.target.checked)} />
          Data forwarding
        </label>
        <label className="field">
          <span>Branch predictor</span>
          <select value={o.predictor} disabled={o.model !== 'pipelined'}
                  onChange={(e) => set('predictor', e.target.value as Options['predictor'])}>
            <option value="static">static (not taken)</option>
            <option value="1bit">1-bit</option>
            <option value="2bit">2-bit</option>
          </select>
        </label>
        {num('btbEntries', 'BTB entries', 1, 1024)}
        {num('maxCycles', 'Cycle limit', 1000, 100000000)}
      </fieldset>
      <fieldset>
        <legend>
          <label className="check">
            <input type="checkbox" checked={o.virtualMemory} onChange={(e) => set('virtualMemory', e.target.checked)} />
            Virtual memory
          </label>
        </legend>
        <div className={o.virtualMemory ? '' : 'disabled'}>
          {num('pageSize', 'Page size (bytes)', 16, 65536, 'power of two')}
          {num('frames', 'Physical frames', 2, 4096)}
          {num('tlbEntries', 'TLB entries (0 = none)', 0, 4096)}
          <label className="field">
            <span>Replacement</span>
            <select value={o.policy} onChange={(e) => set('policy', e.target.value as Options['policy'])}>
              <option value="fifo">FIFO</option>
              <option value="lru">LRU</option>
              <option value="clock">Clock (second chance)</option>
              <option value="opt">Optimal</option>
            </select>
          </label>
          {num('faultCycles', 'Page fault cost (cycles)', 0, 1000000)}
          {num('walkCycles', 'TLB miss cost (cycles)', 0, 100000)}
        </div>
      </fieldset>
      <button className="link" onClick={() => onChange(DEFAULT_OPTIONS)}>Restore defaults</button>
    </div>
  )
}
