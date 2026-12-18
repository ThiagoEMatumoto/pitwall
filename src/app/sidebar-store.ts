import { create } from 'zustand'
import { prefsApi } from '@/lib/ipc'

export const SIDEBAR_COLLAPSED_KEY = 'shell.sidebarCollapsed'

interface ShellSidebarState {
  // Recolhida = rail só de ícones. Persistido em app_prefs.
  collapsed: boolean
  loaded: boolean
  load: () => Promise<void>
  toggle: () => Promise<void>
}

export const useShellSidebarStore = create<ShellSidebarState>((set, get) => ({
  collapsed: false,
  loaded: false,

  load: async () => {
    if (get().loaded) return
    const persisted = await prefsApi.get<unknown>(SIDEBAR_COLLAPSED_KEY)
    // Um clique antes de as prefs chegarem já gravou a escolha nova: ela vence.
    if (get().loaded) return
    set({ collapsed: persisted === true, loaded: true })
  },

  toggle: async () => {
    const next = !get().collapsed
    set({ collapsed: next, loaded: true })
    await prefsApi.set(SIDEBAR_COLLAPSED_KEY, next)
  },
}))
