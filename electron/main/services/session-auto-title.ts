// O grafo dispara o título inicial. Claude resume o primeiro pedido, Codex
// usa apenas a conversa local. Um título explícito da sessão via MCP vence.
import type { SessionGraphNode } from '../../../shared/types/session-graph'
import type { SessionTitleResult } from './session-purpose'
import { isChildSessionNode, type AutoTitleSource } from '../../../shared/session-title'

export const AUTO_TITLE_MAX_CONCURRENT = 2
export const AUTO_TITLE_RETRY_MS = 5 * 60_000
export const AUTO_TITLE_MAX_ATTEMPTS = 2

export type AutoTitleNode = Pick<
  SessionGraphNode,
  | 'sessionId'
  | 'ccSessionId'
  | 'provider'
  | 'status'
  | 'titleSource'
  | 'autoTitle'
  | 'hierarchyMotherId'
  | 'childOfHandoffId'
>

export function isAutoTitleCandidate(n: AutoTitleNode): boolean {
  return (
    n.status !== 'ended' &&
    (n.provider === 'codex' || !!n.ccSessionId) &&
    n.titleSource !== 'manual' &&
    !n.autoTitle?.trim() &&
    !isChildSessionNode(n)
  )
}

export interface AutoTitleStats {
  attempts: number
  succeeded: number
  failed: number
  discarded: number
  gaveUp: number
  running: number
}

export interface AutoTitlerDeps {
  readCodexTitle: (sessionId: string) => Promise<string | null>
  readPrompt: (ccSessionId: string) => string | null
  summarize: (ccSessionId: string) => Promise<SessionTitleResult>
  // true = gravou (o store recusa se já há manual/self).
  save: (sessionId: string, title: string, source: AutoTitleSource) => boolean
  onSaved: (
    sessionId: string,
    ccSessionId: string | null,
    title: string,
    source: AutoTitleSource,
  ) => void
  now?: () => number
  log?: (event: string, data: Record<string, unknown>) => void
}

export interface AutoTitler {
  consider: (nodes: readonly AutoTitleNode[]) => void
  stats: () => AutoTitleStats
  // Espera as gerações em voo (testes e shutdown).
  idle: () => Promise<void>
}

const defaultLog = (event: string, data: Record<string, unknown>) =>
  console.info(`[auto-title] ${JSON.stringify({ event, ...data })}`)

export function createAutoTitler(deps: AutoTitlerDeps): AutoTitler {
  const now = deps.now ?? Date.now
  const log = deps.log ?? defaultLog
  const queuedCodex = new Set<string>()
  const running = new Map<string, Promise<void>>()
  // Conversas encerradas para este processo do app: gravou, foi recusada ou desistiu.
  const done = new Set<string>()
  const tries = new Map<string, { count: number; lastAt: number }>()
  const counters = { attempts: 0, succeeded: 0, failed: 0, discarded: 0, gaveUp: 0 }

  const stats = (): AutoTitleStats => ({ ...counters, running: running.size })

  function persist(sessionId: string, cc: string | null, title: string) {
    const source = cc ? 'llm' : 'prompt'
    done.add(cc ?? sessionId)
    if (!deps.save(sessionId, title, source)) {
      counters.discarded++
      log('discarded', { sessionId, ...stats() })
      return
    }
    counters.succeeded++
    deps.onSaved(sessionId, cc, title, source)
    log('saved', { sessionId, ...stats() })
  }

  async function generate(sessionId: string, cc: string | null): Promise<void> {
    if (!cc) {
      const title = await deps.readCodexTitle(sessionId)
      if (!title) return
      counters.attempts++
      persist(sessionId, null, title)
      return
    }
    const result = await deps
      .summarize(cc)
      .catch((err): SessionTitleResult => ({ ok: false, error: String(err) }))
    if (!result.ok) {
      counters.failed++
      const count = tries.get(cc)?.count ?? 0
      if (count >= AUTO_TITLE_MAX_ATTEMPTS) {
        counters.gaveUp++
        done.add(cc)
      }
      log('failed', { sessionId, error: result.error, try: count, ...stats() })
      return
    }
    persist(sessionId, cc, result.title)
  }

  function start(id: string, cc: string | null) {
    const key = cc ?? id
    const job = generate(id, cc)
      .catch(() => {
        counters.failed++
        log('failed', { sessionId: id, ...stats() })
      })
      .finally(() => {
        running.delete(key)
        drainCodex()
      })
    running.set(key, job)
  }

  // An empty terminal must not occupy the same slot on every graph refresh.
  function drainCodex() {
    for (const id of queuedCodex) {
      if (running.size >= AUTO_TITLE_MAX_CONCURRENT) break
      queuedCodex.delete(id)
      start(id, null)
    }
  }

  function consider(nodes: readonly AutoTitleNode[]): void {
    queuedCodex.clear()
    for (const n of nodes) {
      if (!isAutoTitleCandidate(n)) continue
      if (n.provider === 'codex') {
        if (!done.has(n.sessionId) && !running.has(n.sessionId)) queuedCodex.add(n.sessionId)
        continue
      }
      const cc = n.ccSessionId
      if (!cc || running.size >= AUTO_TITLE_MAX_CONCURRENT || done.has(cc) || running.has(cc))
        continue
      const prev = tries.get(cc)
      if (prev && now() - prev.lastAt < AUTO_TITLE_RETRY_MS) continue
      if (!deps.readPrompt(cc)) continue
      tries.set(cc, { count: (prev?.count ?? 0) + 1, lastAt: now() })
      counters.attempts++
      start(n.sessionId, cc)
    }
    drainCodex()
  }

  return {
    consider,
    stats,
    idle: async () => {
      while (running.size) await Promise.all([...running.values()])
    },
  }
}
