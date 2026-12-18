import type { DockviewApi } from 'dockview'

// Aba em foco = painel ativo do dockview (id do painel = paneId). É o que o
// AppShell espelha a cada onDidActivePanelChange e passa ao Pista; o focusPaneId
// do store é só um pedido de foco, consumido e limpo no mesmo tick.
export function activePaneIdOf(api: Pick<DockviewApi, 'activePanel'>): string | null {
  return api.activePanel?.id ?? null
}
