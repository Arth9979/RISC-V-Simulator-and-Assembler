// Example programs, read from ../examples/*.asm at build time.
const files = import.meta.glob('../../examples/*.asm', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

const ORDER = ['hazards', 'fibonacci', 'bubblesort', 'factorial', 'syscalls']
const TITLES: Record<string, string> = {
  hazards: 'Pipeline hazards',
  fibonacci: 'Fibonacci',
  bubblesort: 'Bubble sort',
  factorial: 'Recursive factorial',
  syscalls: 'System calls and sbrk',
}

export interface Example {
  id: string
  title: string
  source: string
}

export const EXAMPLES: Example[] = Object.entries(files)
  .map(([path, source]) => {
    const id = path.split('/').pop()!.replace(/\.asm$/, '')
    return { id, title: TITLES[id] ?? id, source }
  })
  .sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99))
