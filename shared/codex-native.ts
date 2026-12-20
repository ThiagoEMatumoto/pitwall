import type { CodexMessage } from './codex-chat'

export interface CodexNativeState {
  status: 'starting' | 'working' | 'waiting' | 'idle' | 'ended'
  model: string | null
  usage?: { total: number; output: number; context: number; limit: number | null }
  messages: CodexMessage[]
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
}

export interface CodexModel {
  id: string
  name: string
  efforts: string[]
  defaultEffort: string
}
