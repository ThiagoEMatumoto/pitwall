// Só estes campos podem atravessar o IPC. Nada de credenciais ou respostas MCP brutas.
export type MemoryHit = { source: string; snippet: string }
export type MemoryResult =
  | { status: 'ok'; hits: MemoryHit[]; queriedAt: string }
  | { status: 'disabled' | 'unauthorized' | 'invalid' | 'unavailable' }
