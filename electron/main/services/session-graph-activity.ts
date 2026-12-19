import type { GlobalActivityBatch } from '../../../shared/types/ipc'
import type { IndexEntry } from './session-activity'

// Só o main conhece o índice. A referência do batch chega intacta ao onBroadcast,
// sem acrescentar campos ao IPC nem repetir a leitura dos arquivos no watcher.
const signatures = new WeakMap<GlobalActivityBatch, string>()

export function stampGraphActivity(
  batch: GlobalActivityBatch,
  index: ReadonlyMap<string, IndexEntry>,
): void {
  signatures.set(
    batch,
    JSON.stringify(
      batch.map(({ ccSessionId, status, attentionReason, lastActivityAt }) => {
        const entry = index.get(ccSessionId)
        return [
          ccSessionId,
          status,
          attentionReason,
          status === 'working' ? null : lastActivityAt,
          entry && status === 'working' ? { ...entry, updatedAt: null } : entry,
        ]
      }),
    ),
  )
}

export function graphActivitySignature(batch: unknown): string | undefined {
  return Array.isArray(batch) ? signatures.get(batch) : undefined
}
