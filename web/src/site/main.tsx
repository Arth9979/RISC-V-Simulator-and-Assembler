// Entry point of the website pages (everything except the simulator in app/). Each page's index.html says
// which page it is (data-page) and how far it is from the site root (data-root, for relative links).
import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import '../index.css'
import { PAGE, href } from './links'
import { Shell } from './Shell'

// Old links to the simulator (it used to live at the root with hash routes) still work.
if (PAGE === '' && /^#\/(pipeline|memory|vm|analytics|events)\b/.test(window.location.hash))
  window.location.replace(href('app/') + window.location.hash)

const Home = lazy(() => import('./Home'))
const Docs = lazy(() => import('./docs/Docs'))
const Examples = lazy(() => import('./Examples'))
const About = lazy(() => import('./About'))

function Page() {
  if (PAGE.startsWith('docs/')) return <Docs />
  if (PAGE === 'examples/') return <Examples />
  if (PAGE === 'about/') return <About />
  return <Home />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Shell>
      <Suspense fallback={<div className="min-h-[60vh]" />}>
        <Page />
      </Suspense>
    </Shell>
  </StrictMode>,
)
