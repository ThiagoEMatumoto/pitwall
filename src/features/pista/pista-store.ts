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
  // Contextos alternados nesta sessão: o load, que chega depois, não desfaz um
  // Ctrl+J/clique feito durante o boot.
  touched: PistaContext[]
  // Pedido de foco no 1º card. Nonce, não booleano: dois pedidos seguidos
  // precisam disparar duas vezes.
  focusNonce: number
  load: () => Promise<void>
  setExpanded: (context: PistaContext, value: boolean) => Promise<void>
}

export const usePistaStore = create<PistaState>((set, get) => ({
  expanded: { ...DEFAULT_EXPANDED },
  loaded: false,
  touched: [],
  focusNonce: 0,

  load: async () => {
    if (get().loaded) return
    const [projects, other] = await Promise.all([
      prefsApi.get<boolean>(PISTA_PREF_KEYS.projects),
      prefsApi.get<boolean>(PISTA_PREF_KEYS.other),
    ])
    const { expanded, touched } = get()
    const resolve = (context: PistaContext, persisted: unknown) => {
      if (touched.includes(context)) return expanded[context]
      return typeof persisted === 'boolean' ? persisted : DEFAULT_EXPANDED[context]
    }
    set({
      expanded: { projects: resolve('projects', projects), other: resolve('other', other) },
      loaded: true,
    })
  },

  setExpanded: async (context, value) => {
    const { expanded, touched } = get()
    set({
      expanded: { ...expanded, [context]: value },
      touched: touched.includes(context) ? touched : [...touched, context],
    })
    await prefsApi.set(PISTA_PREF_KEYS[context], value)
  },
}))

// Quem tinha o foco antes de expandir pelo atalho (tipicamente o Composer; do
// xterm o atalho não vem, a tecla é do PTY): recolher devolve o foco para lá.
let focusOrigin: HTMLElement | null = null

function dockElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>(DOCK_SELECTOR)
}

// Atalho do Pista (persistido por contexto). Recolhido → expande e leva o foco
// ao 1º card à vista. Expandido com o foco fora do dock → só leva o foco a ele: no
// 'other' o dock já nasce aberto, e recolher ali tirava o atalho de chegar nele.
// Expandido com o foco dentro → recolhe e devolve o foco a quem o tinha.
export function togglePista(context: PistaContext): void {
  const state = usePistaStore.getState()
  const active = document.activeElement
  const focusedInDock =
    active instanceof HTMLElement && dockElement()?.contains(active) ? active : null
  if (state.expanded[context] && focusedInDock) {
    void state.setExpanded(context, false)
    if (focusOrigin?.isConnected) focusOrigin.focus()
    else focusedInDock.blur()
    focusOrigin = null
    return
  }
  focusOrigin =
    active instanceof HTMLElement && active !== document.body && !focusedInDock ? active : null
  usePistaStore.setState({ focusNonce: state.focusNonce + 1 })
  if (!state.expanded[context]) void state.setExpanded(context, true)
}

// Botão do dock: pelo mouse só alterna, sem levar o foco ao 1º card. Recolher
// esquece a origem: um Ctrl+J depois não deve puxar o foco para um lugar antigo.
export function clickTogglePista(context: PistaContext): void {
  const state = usePistaStore.getState()
  const next = !state.expanded[context]
  if (!next) focusOrigin = null
  void state.setExpanded(context, next)
}
