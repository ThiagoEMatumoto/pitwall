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

// Para onde recolher devolve o foco: o último foco fora do dock e dos overlays dele.
// Fonte única: o rastreador de focusin do PistaDock (usePistaTransient) e o atalho,
// ao expandir, escrevem aqui; todo recolher (setExpanded false: Esc, atalho, botão,
// card escolhido) a esquece. Do xterm o atalho não vem: lá a tecla é do PTY.
let focusOrigin: HTMLElement | null = null

export function notePistaFocusOrigin(el: HTMLElement | null): void {
  focusOrigin = el
}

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
    if (!value) focusOrigin = null
    const { expanded, touched } = get()
    set({
      expanded: { ...expanded, [context]: value },
      touched: touched.includes(context) ? touched : [...touched, context],
    })
    await prefsApi.set(PISTA_PREF_KEYS[context], value)
  },
}))

function dockElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>(DOCK_SELECTOR)
}

// Recolhe e devolve o foco a quem o tinha antes do dock. Sem origem, ou com ela
// escondida (outra área), o foco só sai do dock: nunca fica num card recolhido.
export function collapsePistaReturningFocus(
  context: PistaContext,
  dock: HTMLElement | null = dockElement(),
): void {
  const origin = focusOrigin
  void usePistaStore.getState().setExpanded(context, false)
  if (origin?.isConnected) origin.focus()
  const active = document.activeElement
  if (active instanceof HTMLElement && dock?.contains(active)) active.blur()
}

// Atalho do Pista (persistido por contexto). Recolhido → expande e leva o foco
// ao 1º card à vista. Expandido com o foco fora do dock → só leva o foco a ele: no
// 'other' o dock já nasce aberto, e recolher ali tirava o atalho de chegar nele.
// Expandido com o foco dentro → recolhe e devolve o foco a quem o tinha.
export function togglePista(context: PistaContext): void {
  const state = usePistaStore.getState()
  const active = document.activeElement
  const focusedInDock = active instanceof HTMLElement && dockElement()?.contains(active) === true
  if (state.expanded[context] && focusedInDock) {
    collapsePistaReturningFocus(context)
    return
  }
  // Vindo de fora, a origem é exatamente de onde o atalho partiu (nada focado: nenhuma).
  if (!focusedInDock)
    notePistaFocusOrigin(active instanceof HTMLElement && active !== document.body ? active : null)
  usePistaStore.setState({ focusNonce: state.focusNonce + 1 })
  if (!state.expanded[context]) void state.setExpanded(context, true)
}

// Botão do dock: pelo mouse só alterna, sem levar o foco ao 1º card. Recolher
// esquece a origem (setExpanded): um Ctrl+J depois não puxa o foco para um lugar antigo.
export function clickTogglePista(context: PistaContext): void {
  const state = usePistaStore.getState()
  const next = !state.expanded[context]
  void state.setExpanded(context, next)
}
