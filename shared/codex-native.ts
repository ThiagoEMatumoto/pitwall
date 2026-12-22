import type { CodexMessage } from './codex-chat'

// 'notice': decisão que o Pitwall tomou sem perguntar, registrada no histórico.
export type CodexNativeMessage = CodexMessage | { role: 'notice'; text: string }

export interface CodexNativeState {
  status: 'starting' | 'working' | 'waiting' | 'idle' | 'ended'
  model: string | null
  usage?: { total: number; output: number; context: number; limit: number | null }
  messages: CodexNativeMessage[]
  approvals: CodexApproval[]
  error: string | null
  activityAt: number
}

export interface CodexApproval {
  id: string
  kind: 'command' | 'file'
  detail: string
  reason: string | null
  cwd: string | null
  // Acesso à rede pedido por este comando.
  network?: { host: string; protocol: string }
}

export interface CodexModel {
  id: string
  name: string
  efforts: string[]
  defaultEffort: string
}
