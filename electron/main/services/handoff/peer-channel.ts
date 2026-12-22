import type { AgentProviderId } from '../../../../shared/types/ipc'

type Provider = AgentProviderId | null | undefined

// O SendMessage é da Claude Code e só existe entre duas sessões Claude. Com Codex em
// qualquer ponta, a mãe fala por handoff_message/handoff_answer e a filha só por
// handoff_progress/handoff_ask/handoff_report.
export function hasSendMessage(mother: Provider, child: Provider): boolean {
  return (mother ?? 'claude') === 'claude' && (child ?? 'claude') === 'claude'
}
