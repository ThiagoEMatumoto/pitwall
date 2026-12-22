import { getDb } from './db'
import { hasSendMessage } from './handoff/peer-channel'
import type { AgentProviderId } from '../../../shared/types/ipc'

export function sessionProvider(sessionId: string | null | undefined): AgentProviderId | undefined {
  if (!sessionId) return undefined
  const row = getDb().prepare('SELECT provider FROM sessions WHERE id = ?').get(sessionId) as
    { provider: AgentProviderId } | undefined
  return row?.provider
}

export function sessionsHaveSendMessage(
  mother: string | null | undefined,
  child: string | null | undefined,
): boolean {
  return hasSendMessage(sessionProvider(mother), sessionProvider(child))
}
