import { useEffect } from 'react'
import { Network, SquareTerminal } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { formatCombo, matchCombo, resolveCombo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import { useAppStore } from '@/store/appStore'
import { useProjectsViewStore, type ProjectsView } from './projects-view-store'

const OPTIONS: Array<{ view: ProjectsView; label: string; icon: typeof Network }> = [
  { view: 'map', label: 'Mapa', icon: Network },
  { view: 'terminals', label: 'Terminais', icon: SquareTerminal },
]

// Alternador Mapa ⇄ Terminais no topo da área Projetos. Dono do próprio atalho
// (projects.toggleMap): só reage com a área Projetos na frente.
export function ProjectsViewToggle() {
  const view = useProjectsViewStore((s) => s.view)
  const setView = useProjectsViewStore((s) => s.setView)
  const overrides = useKeybindingsStore((s) => s.overrides)
  const combo = resolveCombo('projects.toggleMap', overrides)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useAppStore.getState().area !== 'projects' || !matchCombo(e, combo)) return
      e.preventDefault()
      e.stopPropagation()
      useProjectsViewStore.getState().toggleView()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [combo])

  return (
    <div
      role="group"
      aria-label="Vista da área Projetos"
      title={`Alternar vista (${formatCombo(combo)})`}
      className="m-g1 flex shrink-0 items-center gap-g0h rounded-control border border-[var(--color-border)] p-g0h text-caption"
    >
      {OPTIONS.map((o) => (
        <button
          key={o.view}
          type="button"
          aria-pressed={view === o.view}
          data-testid={`projects-view-${o.view}`}
          onClick={() => setView(o.view)}
          className={`focus-ring flex items-center gap-g1 rounded-control px-g1 py-g0h transition ${
            view === o.view
              ? 'bg-[var(--color-surface-2)] text-[var(--color-text)]'
              : 'text-[var(--color-text-dim)] hover:text-[var(--color-text)]'
          }`}
        >
          <Icon as={o.icon} size={12} />
          {o.label}
        </button>
      ))}
    </div>
  )
}
