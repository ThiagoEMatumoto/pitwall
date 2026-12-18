import { create } from 'zustand'
import { useAppStore, type Area } from '@/store/appStore'

// Histórico de áreas da toolbar (voltar/avançar), no modelo do navegador: trocar
// de área corta o "avançar" e empilha; voltar/avançar só move o cursor.
export interface AreaHistory {
  entries: Area[]
  index: number
}

export const AREA_HISTORY_LIMIT = 50

export function pushArea(h: AreaHistory, area: Area): AreaHistory {
  // Voltar/avançar já moveu o cursor antes de trocar a área: o eco não empilha.
  if (h.entries[h.index] === area) return h
  const entries = [...h.entries.slice(0, h.index + 1), area].slice(-AREA_HISTORY_LIMIT)
  return { entries, index: entries.length - 1 }
}

export function stepArea(h: AreaHistory, delta: 1 | -1): AreaHistory | null {
  const index = h.index + delta
  if (index < 0 || index >= h.entries.length) return null
  return { entries: h.entries, index }
}

export const useAreaHistoryStore = create<AreaHistory>(() => ({ entries: [], index: -1 }))

function step(delta: 1 | -1): void {
  const next = stepArea(useAreaHistoryStore.getState(), delta)
  if (!next) return
  useAreaHistoryStore.setState(next)
  useAppStore.getState().setArea(next.entries[next.index])
}

export const goBackArea = (): void => step(-1)
export const goForwardArea = (): void => step(1)

export function useAreaHistoryNav(): { canBack: boolean; canForward: boolean } {
  const canBack = useAreaHistoryStore((s) => s.index > 0)
  const canForward = useAreaHistoryStore((s) => s.index < s.entries.length - 1)
  return { canBack, canForward }
}

// Segue appStore.area (sidebar, paleta, atalhos, abrir sessão — qualquer origem).
// O AppShell liga uma vez; devolve o unsubscribe.
export function startAreaHistory(): () => void {
  useAreaHistoryStore.setState((h) => pushArea(h, useAppStore.getState().area))
  return useAppStore.subscribe((s, prev) => {
    if (s.area !== prev.area) useAreaHistoryStore.setState((h) => pushArea(h, s.area))
  })
}
