import { nativeCodex } from '../codex-native'
import { getDb } from '../db'
import { getByChildSession } from '../handoff-store'
import { parseSpawnArgs } from '../spawn-args'
import { wakeMotherFor } from './handoff-wake'

const IDLE_GRACE_MS = 60_000

// A completed turn is not a completed handoff. Give the queue time to deliver
// follow-ups, then notify the mother once. Never send a new turn to the child.
export function watchIdleCodexChild(sessionId: string, hasQueued: () => boolean): void {
  const client = nativeCodex(sessionId)
  if (!client || client.turnInterrupted || client.state.status !== 'idle') return
  const h = getByChildSession(sessionId)
  if (h?.status !== 'running' || !h.motherSessionId) return
  const row = getDb()
    .prepare("SELECT spawn_args FROM sessions WHERE id = ? AND provider = 'codex'")
    .get(sessionId) as { spawn_args: string | null } | undefined
  if (!row || !parseSpawnArgs(row.spawn_args)?.handoffChild) return

  const handoffId = h.id
  const idleSince = client.state.activityAt
  const stillIdle = () => {
    const current = nativeCodex(sessionId)
    return (
      current === client &&
      current.state.status === 'idle' &&
      !current.turnInterrupted &&
      current.state.activityAt === idleSince &&
      !hasQueued()
    )
  }
  setTimeout(() => {
    if (stillIdle())
      void wakeMotherFor(handoffId, 'stalled', { actorSessionId: sessionId, stillIdle })
  }, IDLE_GRACE_MS).unref()
}
