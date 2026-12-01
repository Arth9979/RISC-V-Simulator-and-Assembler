// Builds the simulator core to WebAssembly (web/src/generated/rvsim.mjs) with Emscripten.
// Needs emcmake/emcc on PATH (Emscripten SDK) and CMake.
import { execSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const build = join(root, 'build-wasm')
const has = (cmd) => {
  try {
    execSync(`${cmd} --version`, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
if (!has('emcc')) {
  console.error('emcc not found: install the Emscripten SDK and run `emsdk activate latest` (see README)')
  process.exit(1)
}
const generator = has('ninja') ? '-G Ninja' : ''
const run = (cmd) => execSync(cmd, { stdio: 'inherit', cwd: root })
run(`emcmake cmake -S . -B "${build}" ${generator} -DCMAKE_BUILD_TYPE=Release`)
run(`cmake --build "${build}"`)
