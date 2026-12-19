// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { applyGraphPatch, type GraphSnapshot, type GraphUpdate } from '../../../shared/session-graph-patch'
import type { SessionGraph, SessionGraphNode } from '../../../shared/types/session-graph'
import { createGraphClient } from '../../preload/session-graph'
import { createGraphStream, diffGraph } from './session-graph-stream'

function graph(...ids: string[]): SessionGraph {
  return {
    nodes: ids.map((sessionId) => ({ sessionId, status: 'idle' } as SessionGraphNode)),
    lanes: [{ kind: 'project', projectId: null, name: 'P', color: null, repos: [] }],
    edges: [],
  }
}

const first = { revision: 1, graph: graph('a', 'b') }
const second = { revision: 2, graph: graph('a', 'c') }
const third = { revision: 3, graph: graph('d') }
const patch2 = diffGraph(first, second.graph)!
const patch3 = diffGraph(second, third.graph)!

describe('diff do grafo no main', () => {
  it('não retransmite coleções e linhas iguais, nem altera o snapshot antigo', () => {
    expect(diffGraph(first, structuredClone(first.graph))).toBeNull()
    expect(patch2.nodes?.rows).toEqual([[1, second.graph.nodes[1]]])
    expect(patch2.lanes).toBeUndefined()
    expect(patch2.edges).toBeUndefined()
    const next = applyGraphPatch(first, patch2)
    expect(next).toEqual(second)
    expect(next.graph.nodes[0]).toBe(first.graph.nodes[0])
    expect(next.graph.lanes).toBe(first.graph.lanes)
    expect(first.graph).toEqual(graph('a', 'b'))
    expect(() => applyGraphPatch(first, patch3)).toThrow('incompatível')
  })

  it('uma troca de status em cem sessões transmite somente o nó alterado', () => {
    const initial = graph(...Array.from({ length: 100 }, (_, index) => String(index)))
    const changed = structuredClone(initial)
    changed.nodes[42].status = 'working'
    const patch = diffGraph({ revision: 1, graph: initial }, changed)!
    expect(patch.nodes?.rows).toEqual([[42, changed.nodes[42]]])
    expect(JSON.stringify(patch).length).toBeLessThan(JSON.stringify(changed).length / 10)
  })

  it('reordena, inclui, remove e atualiza coleções aninhadas', () => {
    const changed = graph('b', 'a', 'x')
    changed.nodes[0].status = 'working'
    changed.lanes[0].repos.push({ label: 'Repo', repoId: 'r', sessionIds: ['b'] })
    changed.edges.push({ kind: 'baton', handoffId: 'h', from: 'a', to: 'b' })
    const next = applyGraphPatch(first, diffGraph(first, changed)!)
    expect(next.graph).toEqual(changed)
    const empty = { nodes: [], lanes: [], edges: [] }
    expect(applyGraphPatch(next, diffGraph(next, empty)!).graph).toEqual(empty)
  })

  it('coalesce get e refaz uma vez se um push chegou durante a leitura', async () => {
    const read = vi.fn().mockResolvedValueOnce(first.graph).mockResolvedValue(second.graph)
    const publish = vi.fn()
    const stream = createGraphStream(read, publish)
    const initial = stream.get()
    expect(stream.get()).toBe(initial)
    stream.requestPush()
    stream.requestPush()
    expect(await initial).toEqual(first)
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(patch2))
    expect(read).toHaveBeenCalledTimes(2)
    expect(await stream.get()).toEqual(second)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('uma leitura que falhou não bloqueia o próximo get ou uma segunda janela', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('io')).mockResolvedValueOnce(first.graph)
      .mockResolvedValueOnce(second.graph)
    const publish = vi.fn()
    const stream = createGraphStream(read, publish)
    await expect(stream.get()).rejects.toThrow('io')
    await stream.get()
    expect(await stream.get()).toEqual(second)
    expect(publish).toHaveBeenCalledWith(patch2)
  })
})

function client(read: () => Promise<GraphSnapshot>) {
  let receive: (payload: GraphUpdate) => void = () => {}
  const stop = vi.fn()
  const subscribe = vi.fn((callback: typeof receive) => {
    receive = callback
    return stop
  })
  return { ...createGraphClient(read, subscribe), send: (data: GraphUpdate) => receive(data), stop, subscribe }
}

describe('grafo no preload', () => {
  it('um listener por janela, cancelamentos independentes e sem replay de patch', async () => {
    const view = client(async () => first)
    const handler = vi.fn()
    const a = view.onUpdated(handler)
    const b = view.onUpdated(handler)
    expect(view.subscribe).toHaveBeenCalledTimes(1)
    expect(await view.get()).toEqual(first.graph)
    view.send(patch2)
    view.send(patch2)
    expect(handler).toHaveBeenCalledTimes(2)
    expect(handler).toHaveBeenCalledWith(second.graph)
    a()
    a()
    expect(view.stop).not.toHaveBeenCalled()
    view.send(patch3)
    expect(handler).toHaveBeenCalledTimes(3)
    expect(handler).toHaveBeenLastCalledWith(third.graph)
    b()
    expect(view.stop).toHaveBeenCalledTimes(1)
  })

  it('pede uma foto em vez de aplicar um patch sobre a base errada', async () => {
    const read = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(third)
    const view = client(read)
    const handler = vi.fn()
    view.onUpdated(handler)
    await view.get()
    view.send(patch3)
    view.send(patch3)
    expect(await view.get()).toEqual(third.graph)
    expect(read).toHaveBeenCalledTimes(2)
    expect(handler.mock.calls).toEqual([[third.graph]])
  })

  it('uma atualização ultrapassa a carga inicial, sem sobrescrever o estado novo', async () => {
    const view = client(async () => first)
    const handler = vi.fn()
    view.onUpdated(handler)
    const result = view.get()
    view.send(second)
    expect(await result).toEqual(second.graph)
    expect(handler.mock.calls).toEqual([[second.graph]])
  })

  it('um patch durante a carga força uma foto posterior se a base ainda não chegou', async () => {
    const view = client(vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second))
    const handler = vi.fn()
    view.onUpdated(handler)
    const result = view.get()
    view.send(patch2)
    expect(await result).toEqual(second.graph)
    expect(handler.mock.calls).toEqual([[second.graph]])
  })

  it('recupera a primeira carga com falha mesmo sem nenhum push posterior', async () => {
    vi.useFakeTimers()
    try {
      const read = vi.fn().mockRejectedValueOnce(new Error('io')).mockResolvedValue(first)
      const view = client(read)
      const handler = vi.fn()
      const off = view.onUpdated(handler)
      await expect(view.get()).rejects.toThrow('io')
      await vi.advanceTimersByTimeAsync(2000)
      expect(handler.mock.calls).toEqual([[first.graph]])
      expect(read).toHaveBeenCalledTimes(2)
      off()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('recupera a última atualização mesmo se o pedido de ressincronização falhar', async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const read = vi.fn().mockRejectedValueOnce(new Error('io')).mockResolvedValue(third)
      const view = client(read)
      const handler = vi.fn()
      const off = view.onUpdated(handler)
      view.send(patch3)
      await vi.advanceTimersByTimeAsync(2000)
      expect(handler.mock.calls).toEqual([[third.graph]])
      expect(read).toHaveBeenCalledTimes(2)
      off()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      log.mockRestore()
      vi.useRealTimers()
    }
  })

  it('um assinante que falha não bloqueia os demais', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const view = client(async () => first)
      const handler = vi.fn()
      view.onUpdated(() => {
        throw new Error('desmontado')
      })
      view.onUpdated(handler)
      view.send(first)
      expect(handler.mock.calls).toEqual([[first.graph]])
    } finally {
      log.mockRestore()
    }
  })

  it('permite cancelar a última assinatura durante a entrega da ressincronização', async () => {
    const view = client(async () => second)
    const off = view.onUpdated(() => off())
    view.send(patch2)
    expect(await view.get()).toEqual(second.graph)
    expect(view.stop).toHaveBeenCalledTimes(1)
  })

  it('descarta leitura em voo após a última saída e recupera após reload', async () => {
    const view = client(vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(third))
    const old = vi.fn()
    const stop = view.onUpdated(old)
    view.send(patch2)
    stop()
    const handler = vi.fn()
    view.onUpdated(handler)
    view.send(patch3)
    expect(await view.get()).toEqual(third.graph)
    expect(old).not.toHaveBeenCalled()
    expect(handler.mock.calls).toEqual([[third.graph]])
  })
})
