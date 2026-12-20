import type { CodexNativeClient } from './codex-native-client'

// Same lifecycle keys as PTYs, separate transport. A terminal write must never
// reach the JSON-RPC stream (even while a command is waiting for approval).
export const nativeSessions = new Map<string, { client: CodexNativeClient; ready: Promise<void> }>()

export function nativeCodex(sessionId: string) {
  return nativeSessions.get(sessionId)?.client
}

export function requireNativeCodex(sessionId: string) {
  const client = nativeCodex(sessionId)
  if (!client) throw new Error('O Chat do Codex não está ativo.')
  return client
}

export function nativeActivity(sessionId: string) {
  const state = nativeCodex(sessionId)?.state
  if (!state) return null
  return {
    status: state.status,
    lastActivityAt: state.activityAt,
    ...(state.usage
      ? { tokens: { output: state.usage.output, context: state.usage.context } }
      : {}),
    lastText:
      state.messages
        .slice()
        .reverse()
        .find((msg) => msg.role === 'assistant')
        ?.text.slice(0, 240) ?? null,
    attentionReason: state.approvals.length ? ('permission' as const) : undefined,
  }
}
