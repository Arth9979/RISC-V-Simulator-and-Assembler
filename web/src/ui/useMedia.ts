import { useSyncExternalStore } from 'react'

/** True while the media query matches (e.g. '(max-width: 767px)'). */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = window.matchMedia(query)
      m.addEventListener('change', on)
      return () => m.removeEventListener('change', on)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

/** Phone-sized screens: panels stack instead of sitting side by side. */
export const COMPACT = '(max-width: 767px)'
