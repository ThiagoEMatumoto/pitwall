import { useEffect, useState } from 'react'

// Em 900 px, 232 px de navegação e 264 px de projetos deixariam só 404 px
// para as sessões. A escolha de abrir uma lateral aqui vale só neste modo.
const NARROW = '(max-width: 1024px)'

export function useSessionPanels(inSession: boolean) {
  const [query] = useState(() => window.matchMedia?.(NARROW))
  const [narrow, setNarrow] = useState(() => query?.matches ?? false)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [projectsOpen, setProjectsOpen] = useState(false)
  const compact = inSession && narrow

  useEffect(() => {
    if (!query) return
    const update = () => setNarrow(query.matches)
    query.addEventListener('change', update)
    update()
    return () => query.removeEventListener('change', update)
  }, [query])

  useEffect(() => {
    if (!compact) {
      setNavigationOpen(false)
      setProjectsOpen(false)
    }
  }, [compact])

  if (!compact) return null
  return {
    navigation: {
      collapsed: !navigationOpen,
      toggle: () => setNavigationOpen((open) => !open),
    },
    projects: {
      collapsed: !projectsOpen,
      toggle: () => setProjectsOpen((open) => !open),
    },
  }
}
