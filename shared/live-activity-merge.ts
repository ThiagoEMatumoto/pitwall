import type { GlobalActivityBatch, LiveSessionInfo } from './types/ipc'

type Tokens = LiveSessionInfo['tokens']

const sameTokens = (a: Tokens, b: Tokens): boolean =>
  a?.output === b?.output && a?.context === b?.context

// Só os campos que o merge escreve: o resto do objeto vem intacto do spread.
const sameActivity = (a: LiveSessionInfo, b: LiveSessionInfo): boolean =>
  a.status === b.status &&
  a.lastActivityAt === b.lastActivityAt &&
  a.lastText === b.lastText &&
  a.attentionReason === b.attentionReason &&
  sameTokens(a.tokens, b.tokens)

// Merge incremental por ccSessionId: atualiza só entradas existentes, ignora ids
// desconhecidos (o snapshot/refetch é quem adiciona/remove). Sessão sem mudança
// volta o mesmo objeto e batch sem mudança volta o mesmo array: o batch chega a
// cada tick do watch global e cada referência nova re-renderiza quem assina a lista.
export function mergeGlobalActivity(
  list: LiveSessionInfo[],
  batch: GlobalActivityBatch,
): LiveSessionInfo[] {
  const byId = new Map(batch.map((b) => [b.ccSessionId, b]))
  const next = list.map((sess) => {
    const u = byId.get(sess.ccSessionId)
    if (!u) return sess
    const merged: LiveSessionInfo = {
      ...sess,
      status: u.status,
      lastActivityAt: u.lastActivityAt,
      lastText: u.lastText !== undefined ? u.lastText : sess.lastText,
      tokens: u.tokens ?? sess.tokens,
      // Substitui (não herda): ausente no batch = motivo limpo.
      attentionReason: u.attentionReason,
    }
    return sameActivity(sess, merged) ? sess : merged
  })
  return next.some((sess, i) => sess !== list[i]) ? next : list
}

// Um nível basta: `repo` chega como objeto novo a cada snapshot do main.
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) =>
    Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  )
}

export function sameLiveSessionFields(
  a: LiveSessionInfo,
  b: LiveSessionInfo,
  skip?: ReadonlySet<string>,
): boolean {
  if (a === b) return true
  const keysOf = (o: LiveSessionInfo) => Object.keys(o) as (keyof LiveSessionInfo)[]
  // União das chaves: `attentionReason: undefined` e chave ausente são iguais.
  for (const k of keysOf(a)) {
    if (!skip?.has(k) && !sameValue(a[k], b[k])) return false
  }
  for (const k of keysOf(b)) {
    if (!(k in a) && !skip?.has(k) && b[k] !== undefined) return false
  }
  return true
}

// Snapshot novo do main (refresh, rename, autoTitle) traz objetos novos mesmo sem
// mudança: reaproveita cada item igual e, se todos forem, a própria lista.
export function reconcileLiveSessions(
  prev: LiveSessionInfo[],
  next: LiveSessionInfo[],
): LiveSessionInfo[] {
  if (prev === next) return prev
  const byId = new Map(prev.map((l) => [l.id, l]))
  const merged = next.map((l) => {
    const p = byId.get(l.id)
    return p && sameLiveSessionFields(p, l) ? p : l
  })
  return merged.length === prev.length && merged.every((l, i) => l === prev[i]) ? prev : merged
}
