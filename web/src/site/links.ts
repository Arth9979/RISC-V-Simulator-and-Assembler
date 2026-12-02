// Links between pages are relative, so the site works at any base path (GitHub Pages serves it from
// /<repository>/).
const root = document.getElementById('root')

/** This page's path relative to the site root: '', 'docs/pipeline/', 'examples/', ... */
export const PAGE = root?.dataset.page ?? ''
const ROOT = root?.dataset.root ?? './'

/** A path relative to the site root ('docs/cli/', 'app/?example=hazards') as a link from this page. */
export const href = (path: string) => ROOT + path

export const GITHUB = 'https://github.com/Arth9979/RISC-V-Simulator-and-Assembler'
export const githubFile = (path: string) => `${GITHUB}/blob/main/${path}`

export const appLink = (example?: string) => href(example ? `app/?example=${example}` : 'app/')
