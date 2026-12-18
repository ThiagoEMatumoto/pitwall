import { create } from 'zustand'
import { prefsApi } from '@/lib/ipc'

export type PistaContext = 'projects' | 'other'

export const PISTA_PREF_KEYS: Record<PistaContext, string> = {
  projects: 'pista.expanded.projects',
  other: 'pista.expanded.other',
}

// Na área de terminais o dock nasce recolhido: expandido, os cards cobririam o
// rodapé do xterm. Fora dela não há terminal embaixo e ele nasce aberto.
const DEFAULT_EXPANDED: Record<PistaContext, boolean> = { projects: false, other: true }

// Raiz do dock (atributo data-pista-dock no PistaDock): o togglePista é chamado
// de fora da árvore dele (atalho no AppShell) e precisa saber se o foco está lá.
const DOCK_SELECTOR = '[data-pista-dock]'

interface PistaState {
  expanded: Record<PistaContext, boolean>
  loaded: boolean
  // Pedido de foco no 1º card. Nonce, não booleano: dois pedidos seguidos
  // precisam disparar duas vezes.
  focusNonce: number
  load: () => Promise<void>
  setExpanded: (context: PistaContext, value: boolean) => Promise<void>
}

export const usePistaStore = create<PistaState>((set, get) => ({
  expanded: { ...DEFAULT_EXPANDED },
  loaded: false,
  focusNonce: 0,

  load: async () => {
    if (get().loaded) return
    const [projects, other] = await Promise.all([
      prefsApi.get<boolean>(PISTA_PREF_KEYS.projects),
      prefsApi.get<boolean>(PISTA_PREF_KEYS.other),
    ])
    set({
      expanded: {
        projects: typeof projects === 'boolean' ? projects : DEFAULT_EXPANDED.projects,
        other: typeof other === 'boolean' ? other : DEFAULT_EXPANDED.other,
      },
      loaded: true,
    })
  },

  setExpanded: async (context, value) => {
    set({ expanded: { ...get().expanded, [context]: value } })
    await prefsApi.set(PISTA_PREF_KEYS[context], value)
  },
}))

// Quem tinha o foco antes de expandir pelo atalho (tipicamente o textarea do
// xterm): recolher devolve o foco para lá.
let focusOrigin: HTMLElement | null = null

function dockElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>(DOCK_SELECTOR)
}

// Alterna expandido/recolhido do contexto (persistido). Expandir leva o foco ao
// 1º card; recolher devolve o foco a quem o tinha — só se ele ainda está no
// dock: se o usuário já foi para outro lugar, puxá-lo de volta seria pior.
export function togglePista(context: PistaContext): void {
  const state = usePistaStore.getState()
  const active = document.activeElement
  const dock = dockElement()
  if (!state.expanded[context]) {
    focusOrigin =
      active instanceof HTMLElement && active !== document.body && !dock?.contains(active)
        ? active
        : null
    usePistaStore.setState({ focusNonce: state.focusNonce + 1 })
    void state.setExpanded(context, true)
    return
  }
  const focusedInDock = active instanceof HTMLElement && dock?.contains(active) ? active : null
  void state.setExpanded(context, false)
  if (focusedInDock) {
    if (focusOrigin?.isConnected) focusOrigin.focus()
    else focusedInDock.blur()
  }
  focusOrigin = null
}
