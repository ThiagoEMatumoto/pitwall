import { isDeepStrictEqual } from 'node:util'
import type { GraphPatch, GraphSnapshot, GraphUpdate, RowPatch } from '../../../shared/session-graph-patch'
import type { SessionGraph } from '../../../shared/types/session-graph'

function diffRows<T>(old: T[], next: T[]): RowPatch<T> | undefined {
  const rows: [number, T][] = []
  for (let i = 0; i < next.length; i++) {
    if (!isDeepStrictEqual(old[i], next[i])) rows.push([i, next[i]])
  }
  return rows.length || old.length !== next.length ? { length: next.length, rows } : undefined
}

export function diffGraph(previous: GraphSnapshot, next: SessionGraph): GraphPatch | null {
  const nodes = diffRows(previous.graph.nodes, next.nodes)
  const lanes = diffRows(previous.graph.lanes, next.lanes)
  const edges = diffRows(previous.graph.edges, next.edges)
  if (!nodes && !lanes && !edges) return null
  return { base: previous.revision, revision: previous.revision + 1, nodes, lanes, edges }
}

// Uma única sequência de revisões para todas as janelas. Um get que encontra
// dados mais novos também avisa as outras janelas, sem trocar a base em silêncio.
export function createGraphStream(
  read: (push: boolean) => Promise<SessionGraph>,
  publish: (update: GraphUpdate) => void,
) {
  let snapshot: GraphSnapshot | undefined
  let pending: Promise<GraphSnapshot> | undefined
  let dirty = false

  async function refresh(push: boolean): Promise<GraphSnapshot> {
    const graph = await read(push)
    if (!snapshot) {
      snapshot = { revision: 1, graph }
      if (push) publish(snapshot)
    } else {
      const patch = diffGraph(snapshot, graph)
      if (patch) {
        snapshot = { revision: patch.revision, graph }
        publish(patch)
      }
    }
    return snapshot
  }

  function get(push = false): Promise<GraphSnapshot> {
    if (pending) {
      if (push) dirty = true
      return pending
    }
    pending = refresh(push).finally(() => {
      pending = undefined
      if (dirty) {
        dirty = false
        requestPush()
      }
    })
    return pending
  }

  function requestPush(): void {
    void get(true).catch((err) => console.error('[session-graph] atualização falhou:', err))
  }

  return { get: () => get(), requestPush }
}
