import type { SessionGraph } from './types/session-graph'

export interface GraphSnapshot {
  revision: number
  graph: SessionGraph
}

// Posições relativas à revisão exata. Inclui a nova extensão para que truncar
// uma coleção não exija reenviar os itens que ficaram.
export interface RowPatch<T> {
  length: number
  rows: [number, T][]
}

export type GraphPatch = {
  base: number
  revision: number
} & { [K in keyof SessionGraph]?: RowPatch<SessionGraph[K][number]> }

export type GraphUpdate = GraphSnapshot | GraphPatch

function applyRows<T>(old: T[], patch?: RowPatch<T>): T[] {
  if (!patch) return old
  const next = old.slice(0, patch.length)
  for (const [index, value] of patch.rows) next[index] = value
  return next
}

export function applyGraphPatch(previous: GraphSnapshot, patch: GraphPatch): GraphSnapshot {
  if (previous.revision !== patch.base) throw new Error('Revisão do grafo incompatível')
  return {
    revision: patch.revision,
    graph: {
      nodes: applyRows(previous.graph.nodes, patch.nodes),
      lanes: applyRows(previous.graph.lanes, patch.lanes),
      edges: applyRows(previous.graph.edges, patch.edges),
    },
  }
}
