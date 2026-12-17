import { create } from 'zustand'
import { featuresApi, sessionsApi } from '@/lib/ipc'
import { buildSessionFeatureIndex } from '../../shared/session-feature-index'

// Feature de uma conversa pelo cc: a primeira linha dela que ainda está no índice
// (o bySessionId segue o broadcast de mudança de feature do main).
export function featureIdForCc(
  state: Pick<SessionFeatureState, 'bySessionId' | 'sessionIdsByCc'>,
  ccSessionId: string,
): string | null {
  for (const id of state.sessionIdsByCc[ccSessionId] ?? []) {
    const featureId = state.bySessionId[id]
    if (featureId) return featureId
  }
  return null
}

// Índice REVERSO sessão → feature, montado uma vez, sob demanda, a partir de
// `sessions:list-feature-index` (todas as sessões com feature numa chamada só);
// os vínculos novos do spawn entram por note() sem esperar o hydrate.
interface SessionFeatureState {
  bySessionId: Record<string, string>
  /**
   * cc_session_id → sessions.id das linhas indexadas. Uma pane dormindo só tem o
   * cc (o id dela é sintético): o chip resolve por aqui no mesmo bySessionId.
   */
  sessionIdsByCc: Record<string, string[]>
  featureTitles: Record<string, string>
  hydrated: boolean
  /** Vínculo recém-criado (spawn): entra no índice sem esperar hydrate. */
  note: (sessionId: string, featureId: string) => void
  /** Vínculo desfeito ("sem vínculo" no Mover para feature…). */
  forget: (sessionId: string) => void
  hydrate: () => Promise<void>
}

let hydrating: Promise<void> | null = null

// O main move sessões sozinho (resolução contínua por branch/worktree/fuzzy):
// sem ouvir o broadcast, chip/abas/switcher ficariam na feature antiga.
export function listenSessionFeatureChanges(): () => void {
  return sessionsApi.onFeatureChanged(({ sessionId, featureId }) => {
    const { note, forget } = useSessionFeatureStore.getState()
    if (featureId) note(sessionId, featureId)
    else forget(sessionId)
  })
}

export const useSessionFeatureStore = create<SessionFeatureState>((set, get) => ({
  bySessionId: {},
  sessionIdsByCc: {},
  featureTitles: {},
  hydrated: false,

  note: (sessionId, featureId) => {
    set((s) => ({ bySessionId: { ...s.bySessionId, [sessionId]: featureId } }))
    if (get().featureTitles[featureId]) return
    void featuresApi.get(featureId).then((f) => {
      if (!f) return
      set((s) => ({ featureTitles: { ...s.featureTitles, [f.id]: f.title } }))
    })
  },

  forget: (sessionId) => {
    set((s) => {
      const { [sessionId]: _gone, ...rest } = s.bySessionId
      return { bySessionId: rest }
    })
  },

  hydrate: async () => {
    if (get().hydrated) return
    // Single-flight: N panes montando ao mesmo tempo pedem UM índice só.
    hydrating ??= (async () => {
      const [all, links] = await Promise.all([
        featuresApi.listWithStats({ includeArchived: true }),
        sessionsApi.listFeatureIndex(),
      ])
      // Só features que têm sessão: o resto não tem o que indexar.
      const feats = all.filter((f) => f.sessionCount > 0)
      const { bySessionId, sessionIdsByCc, featureTitles } = buildSessionFeatureIndex(feats, links)
      set((s) => ({
        // O que veio do spawn é mais fresco que o índice: fica por cima.
        bySessionId: { ...bySessionId, ...s.bySessionId },
        sessionIdsByCc,
        featureTitles: { ...featureTitles, ...s.featureTitles },
        hydrated: true,
      }))
    })().finally(() => {
      hydrating = null
    })
    await hydrating
  },
}))
