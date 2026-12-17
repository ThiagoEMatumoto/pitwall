import type { SessionFeatureLink } from './types/ipc'

export interface SessionFeatureIndex {
  bySessionId: Record<string, string>
  sessionIdsByCc: Record<string, string[]>
  featureTitles: Record<string, string>
}

// Índice reverso sessão → feature, na ordem das features recebidas e, dentro de
// cada uma, na ordem dos vínculos (mais recente primeiro). A ordem importa: o
// featureIdForCc fica com a 1ª linha indexada de uma conversa que passou por mais
// de uma feature.
export function buildSessionFeatureIndex(
  feats: ReadonlyArray<{ id: string; title: string }>,
  links: readonly SessionFeatureLink[],
): SessionFeatureIndex {
  const byFeature = new Map<string, SessionFeatureLink[]>()
  for (const link of links) {
    const list = byFeature.get(link.featureId)
    if (list) list.push(link)
    else byFeature.set(link.featureId, [link])
  }
  const bySessionId: Record<string, string> = {}
  const sessionIdsByCc: Record<string, string[]> = {}
  const featureTitles: Record<string, string> = {}
  for (const f of feats) {
    featureTitles[f.id] = f.title
    for (const s of byFeature.get(f.id) ?? []) {
      bySessionId[s.id] = f.id
      if (s.ccSessionId) (sessionIdsByCc[s.ccSessionId] ??= []).push(s.id)
    }
  }
  return { bySessionId, sessionIdsByCc, featureTitles }
}
