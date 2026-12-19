import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('../services/db', () => ({ getDb: vi.fn() }))
vi.mock('../services/pty-manager', () => ({ ptyManager: { runningIds: () => [] } }))
vi.mock('../services/session-activity', () => ({
  buildSessionsFileIndex: () => new Map(),
  buildSessionsFileIndexAsync: async () => new Map(),
  isPidAlive: () => true,
  mapStatus: () => 'idle',
}))
vi.mock('../services/task-store', () => ({ affectedObjectiveIds: () => [] }))

import type { GlobalActivityBatch } from '../../../shared/types/ipc'
import type { IndexEntry } from '../services/session-activity'
import { stampGraphActivity } from '../services/session-graph-activity'
import { broadcast } from '../services/notify'
import { tuiMenuWatch } from '../services/tui-menu-watch'
import { GRAPH_PUSH_DELAY_MS, watchSessionGraph } from './session-graph'

function activity(
  changes: Partial<GlobalActivityBatch[number]> = {},
  file: Partial<IndexEntry> = {},
) {
  const batch: GlobalActivityBatch = [
    { ccSessionId: 'cc', status: 'working', lastActivityAt: Date.now(), ...changes },
  ]
  const entry: IndexEntry = {
    pid: 100,
    procStart: null,
    startedAt: 1,
    statusUpdatedAt: 2,
    status: 'busy',
    updatedAt: Date.now(),
    name: 'demo',
    cwd: '/demo',
    ...file,
  }
  stampGraphActivity(batch, new Map([['cc', entry]]))
  broadcast('session:activity:global', batch)
}

describe('watchSessionGraph', () => {
  let stop: () => void = () => {}
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  it('uma rajada de mudanças vira um push só, ~300ms depois', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)

    broadcast('handoff:updated', {})
    broadcast('repo-deps:updated', {})
    broadcast('session:activity:global', [])
    broadcast('pty:exit', { sessionId: 's' })
    expect(push).not.toHaveBeenCalled()

    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('pulso, foco e status da feature reconstroem o card (feature:updated, loop:updated)', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)
    broadcast('loop:updated', { featureId: 'f1' })
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS)
    broadcast('feature:updated', { id: 'f1' })
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS)
    expect(push).toHaveBeenCalledTimes(2)
  })

  // O batch global igual ao anterior não sai mais: o menu de uma PTY sem
  // session file só chega ao grafo por aqui.
  it("o menu da TUI (tuiMenuWatch 'change') agenda um push, e parar desliga", () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)
    tuiMenuWatch.emit('change', 's1')
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS)
    expect(push).toHaveBeenCalledTimes(1)

    stop()
    tuiMenuWatch.emit('change', 's1')
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('canais que não mexem no grafo não disparam (nem o próprio push)', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)

    broadcast('task:updated', {})
    broadcast('pty:data', 'x')
    broadcast('session-graph:updated', {})
    broadcast('session:activity', {})
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS * 3)
    expect(push).not.toHaveBeenCalled()
  })

  it('dois streams de PTY e transcript não refazem o grafo, mas cada troca de status chega', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)
    const batch = ['a', 'b'].map((ccSessionId) => ({ ccSessionId, status: 'idle' }))
    // Mesma cadência do wave3-stream: uma linha por PTY a cada 200 ms e
    // atualização de transcript a cada 300 ms, com fases de 60 s cada.
    for (let ms = 0; ms < 120_000; ms += 100) {
      for (const session of batch) {
        if (ms % 200 === 0) broadcast('pty:data', { sessionId: session.ccSessionId, data: 'line' })
        if (ms % 300 === 0) broadcast('session:activity', { ...session, lastText: String(ms) })
      }
      if (ms === 60_000) expect(push).not.toHaveBeenCalled()
      // As duas sessões alternam a cada 3 s com defasagem de 1,5 s.
      if (ms >= 63_000 && ms % 1500 === 0) {
        const session = batch[(ms / 1500) % 2]
        session.status = session.status === 'idle' ? 'working' : 'idle'
        broadcast('session:activity:global', batch)
      }
      vi.advanceTimersByTime(100)
    }
    expect(push).toHaveBeenCalledTimes(38)
  })

  it('limita atualizações de streaming a cada 5 s e entrega a última sem novo evento', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)
    for (let i = 0; i < 120; i++) {
      activity({ lastText: String(i), tokens: { output: i, context: 100 } })
      vi.advanceTimersByTime(100)
    }
    expect(push).toHaveBeenCalledTimes(3)
    vi.advanceTimersByTime(5000)
    expect(push).toHaveBeenCalledTimes(4)
    vi.advanceTimersByTime(5000)
    expect(push).toHaveBeenCalledTimes(4)
  })

  it('nome, cwd, atenção, status e hora final furam a espera sem push duplicado', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)
    const step = (...args: Parameters<typeof activity>) => {
      activity(...args)
      vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS)
    }
    step()
    step({ lastText: 'mais texto' })
    expect(push).toHaveBeenCalledTimes(1)
    const renamed = { name: 'outro' }
    const moved = { ...renamed, cwd: '/outro' }
    step({}, renamed)
    step({}, moved)
    step({ attentionReason: 'question' }, moved)
    step({ status: 'idle' }, { ...moved, status: 'idle' })
    step({ status: 'idle' }, { ...moved, status: 'idle' })
    vi.advanceTimersByTime(6000)
    expect(push).toHaveBeenCalledTimes(6)
  })

  it('parar o watch cancela o último refresh de metadados', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)
    activity()
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS)
    activity({ lastText: 'fim' })
    stop()
    vi.advanceTimersByTime(6000)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('atividade contínua não mata o push de fome (coalesce, não reinicia o timer)', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)

    for (let t = 0; t < 1000; t += 100) {
      broadcast('session:activity:global', [])
      vi.advanceTimersByTime(100)
    }
    expect(push.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('parar o watch cancela o push pendente', () => {
    const push = vi.fn()
    stop = watchSessionGraph(push)
    broadcast('handoff:updated', {})
    stop()
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS * 2)
    broadcast('handoff:updated', {})
    vi.advanceTimersByTime(GRAPH_PUSH_DELAY_MS * 2)
    expect(push).not.toHaveBeenCalled()
  })
})
