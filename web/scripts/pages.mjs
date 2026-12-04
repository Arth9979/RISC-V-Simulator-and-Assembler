// The website's pages. `node scripts/pages.mjs` writes an index.html for each (vite.config.ts builds every
// index.html it finds). The simulator itself is app/index.html and is not generated.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PAGES = [
  ['', 'RISC-V Simulator: RV32IM pipeline, caches, virtual memory and scheduling in the browser',
    'Write RISC-V assembly and watch it run: 5-stage pipeline hazards, the datapath, caches, demand paging and six process schedulers, from the same C++17 core compiled to WebAssembly.'],
  ['docs/', 'Overview · Docs', 'How the RISC-V assembler and simulator fit together, and where to start.'],
  ['docs/assembly/', 'Assembly language · Docs', 'Instructions, pseudo-instructions, operands and directives accepted by rvasm.'],
  ['docs/pipeline/', 'CPU and pipeline · Docs', 'The 5-stage pipeline and its datapath: forwarding, stalls, branch prediction with gshare and a return-address stack, precise traps and the single-cycle model.'],
  ['docs/caches/', 'Caches · Docs', 'Instruction and data caches: sets, ways, replacement, write policies and what a miss costs.'],
  ['docs/virtual-memory/', 'Virtual memory · Docs', 'Demand paging, the TLB, replacement policies and the address space.'],
  ['docs/processes/', 'Processes and scheduling · Docs', 'Several programs at once, sleep, nice values and six schedulers: round-robin, FCFS, priority, MLFQ, CFS and EEVDF.'],
  ['docs/mc-format/', '.mc machine format · Docs', 'The .mc machine-code listing written by rvasm and read by rvsim.'],
  ['docs/cli/', 'CLI reference · Docs', 'Every option of rvasm, rvsim and vmsim, with exit codes and JSON output.'],
  ['examples/', 'Examples', 'Example RISC-V programs for pipeline hazards, branch prediction, caches, virtual memory, system calls and scheduling.'],
  ['about/', 'About', 'Architecture of the simulator (C++ core, WebAssembly, Web Worker, React) and how it is verified.'],
]

const ICON = "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 32 32%27%3E%3Crect width=%2732%27 height=%2732%27 rx=%276%27 fill=%27%230b0d10%27/%3E%3Crect x=%271.5%27 y=%271.5%27 width=%2729%27 height=%2729%27 rx=%275%27 fill=%27none%27 stroke=%27%233b4452%27/%3E%3Ctext x=%2716%27 y=%2721%27 font-family=%27monospace%27 font-size=%2712%27 font-weight=%27700%27 fill=%27%23e6edf3%27 text-anchor=%27middle%27%3ERV%3C/text%3E%3C/svg%3E"

const html = (path, title, description) => {
  const depth = path.split('/').filter(Boolean).length
  const root = depth ? '../'.repeat(depth) : './'
  const full = path === '' ? title : `${title} · RISC-V Simulator`
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" href="${ICON}" />
    <meta name="description" content="${description}" />
    <meta name="theme-color" content="#0b0d10" />
    <title>${full}</title>
    <script>
      try { if (localStorage.getItem('rvsim.theme') === 'light') document.documentElement.dataset.theme = 'light' } catch {}
    </script>
  </head>
  <body>
    <div id="root" data-page="${path}" data-root="${root}"></div>
    <script type="module" src="/src/site/main.tsx"></script>
  </body>
</html>
`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const web = join(dirname(fileURLToPath(import.meta.url)), '..')
  for (const [path, title, description] of PAGES) {
    const file = join(web, path, 'index.html')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, html(path, title, description))
  }
  console.log(`wrote ${PAGES.length} pages`)
}
