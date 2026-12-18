import { create } from 'zustand'
import { prefsApi } from '@/lib/ipc'
import { matchCombo, type Combo } from '@/lib/keybindings'

const PREFS_KEY = 'keybindings'

// O Pista ganhou o Ctrl+J e é checado antes em dock-keys.ts: um override antigo
// do crew.focus em Ctrl+J ficaria morto em silêncio, então volta ao padrão.
export function dropStaleCrewFocusOverride(
  overrides: Record<string, Combo>,
): Record<string, Combo> {
  const crew = overrides['crew.focus']
  if (!crew) return overrides
  const ctrlJ = new KeyboardEvent('keydown', { ctrlKey: true, key: 'j', code: 'KeyJ' })
  if (!matchCombo(ctrlJ, crew)) return overrides
  const next = { ...overrides }
  delete next['crew.focus']
  return next
}

interface KeybindingsState {
  overrides: Record<string, Combo>
  loaded: boolean
  load: () => Promise<void>
  setOverride: (id: string, combo: Combo) => Promise<void>
  reset: (id: string) => Promise<void>
}

export const useKeybindingsStore = create<KeybindingsState>((set, get) => ({
  overrides: {},
  loaded: false,

  load: async () => {
    if (get().loaded) return
    const stored = (await prefsApi.get<Record<string, Combo>>(PREFS_KEY)) ?? {}
    const overrides = dropStaleCrewFocusOverride(stored)
    set({ overrides, loaded: true })
    if (overrides !== stored) await prefsApi.set(PREFS_KEY, overrides)
  },

  setOverride: async (id, combo) => {
    const next = { ...get().overrides, [id]: combo }
    set({ overrides: next })
    await prefsApi.set(PREFS_KEY, next)
  },

  reset: async (id) => {
    const next = { ...get().overrides }
    delete next[id]
    set({ overrides: next })
    await prefsApi.set(PREFS_KEY, next)
  },
}))
