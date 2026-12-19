import { applyGraphPatch, type GraphSnapshot, type GraphUpdate } from '../../shared/session-graph-patch'
import type { SessionGraph } from '../../shared/types/session-graph'

// Um cache e um único listener por janela. O renderer continua recebendo grafos
// completos, inclusive quando uma janela nova entra no meio da sequência.
export function createGraphClient(
  read: () => Promise<GraphSnapshot>,
  subscribe: (receive: (update: GraphUpdate) => void) => () => void,
) {
  const listeners = new Set<(graph: SessionGraph) => void>()
  let stop: (() => void) | undefined
  let current: GraphSnapshot | undefined
  let generation = 0
  let wanted = 0
  let delivered = 0
  let pending: Promise<SessionGraph> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  function deliver() {
    if (!current || current.revision < wanted || current.revision <= delivered) return
    if (retry) clearTimeout(retry)
    retry = undefined
    delivered = current.revision
    const graph = current.graph
    for (const handler of listeners) {
      try {
        handler(graph)
      } catch (err) {
        console.error('[session-graph] falha no assinante:', err)
      }
    }
  }

  async function load(owner: number): Promise<SessionGraph> {
    // Um push pode alcançar a janela antes da resposta do get. Se um patch
    // perdeu sua base nesse intervalo, obtenha uma foto posterior ao aviso.
    for (;;) {
      const requested = wanted
      const snapshot = await read()
      if (owner !== generation || !stop) return snapshot.graph
      if (!current || snapshot.revision > current.revision) current = snapshot
      if (current.revision < requested) throw new Error('Snapshot do grafo desatualizado')
      if (current.revision >= wanted) {
        const graph = current.graph
        if (wanted) deliver()
        return graph
      }
    }
  }

  function get(): Promise<SessionGraph> {
    if (!stop) return read().then((s) => s.graph)
    const owner = generation
    pending ??= load(owner)
      .catch((err) => {
        // Sem primeira foto, o main pode ficar estável e nunca enviar um
        // patch. Peça a revisão inicial e entregue-a pelo onUpdated no retry.
        if (owner === generation && !current && !wanted) wanted = 1
        // Uma falha no último patch não pode deixar o mapa parado até a próxima
        // atividade. Uma única tentativa pendente por janela, cancelada na saída.
        if (owner === generation && wanted > delivered && !retry) {
          retry = setTimeout(() => {
            retry = undefined
            resync()
          }, 2000)
        }
        throw err
      })
      .finally(() => {
        if (generation === owner) pending = undefined
      })
    return pending
  }

  function resync() {
    if (pending || !stop) return
    void get().catch((err) => console.error('[session-graph] ressincronização falhou:', err))
  }

  function receive(update: GraphUpdate) {
    if (update.revision <= delivered) return
    wanted = Math.max(wanted, update.revision)
    if (!current || current.revision < update.revision) {
      if ('graph' in update) current = update
      else if (current?.revision === update.base) current = applyGraphPatch(current, update)
      else {
        resync()
        return
      }
    }
    deliver()
  }

  function onUpdated(handler: (graph: SessionGraph) => void) {
    const listener = (graph: SessionGraph) => handler(graph)
    listeners.add(listener)
    const owner = generation
    stop ??= subscribe((update) => {
      if (owner === generation) receive(update)
    })
    return () => {
      if (!listeners.delete(listener) || listeners.size) return
      stop?.()
      stop = undefined
      generation++
      wanted = delivered = 0
      current = pending = undefined
      if (retry) clearTimeout(retry)
      retry = undefined
    }
  }

  return { get, onUpdated }
}
