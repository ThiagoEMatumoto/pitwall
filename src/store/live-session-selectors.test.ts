import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mergeGlobalActivity, reconcileLiveSessions } from '../../shared/live-activity-merge'
import type { GlobalActivityBatch, LiveSessionInfo } from '../../shared/types/ipc'

vi.stubGlobal(
  'window',
  Object.assign(window, {
    api: new Proxy({}, { get: () => new Proxy({}, { get: () => () => undefined }) }),
  }),
)

const { useAppStore } = await import('./appStore')
const {
  selectLiveActivityById,
  selectLiveSessionsCore,
  useLiveActivityById,
  useLiveSessionCore,
  useLiveSessionsCore,
} = await import('./live-session-selectors')

function live(n: number, over: Partial<LiveSessionInfo> = {}): LiveSessionInfo {
  return {
    id: `s${n}`,
    ccSessionId: `cc${n}`,
    name: null,
    title: `sessão ${n}`,
    status: 'idle',
    repo: null,
    projectName: 'pitwall',
    projectIcon: null,
    projectColor: null,
    lastActivityAt: 1000,
    lastText: 'pronto',
    tokens: { output: 10, context: 100 },
    ...over,
  }
}

// O stream real passa pelo mesmo merge que o store aplica a cada batch.
function applyBatch(batch: GlobalActivityBatch): void {
  useAppStore.setState((s) => {
    const next = mergeGlobalActivity(s.liveSessions, batch)
    return next === s.liveSessions ? s : { liveSessions: next }
  })
}

beforeEach(() => {
  useAppStore.setState({ liveSessions: [live(1), live(2), live(3)] })
})
afterEach(cleanup)

describe('selectLiveSessionsCore', () => {
  it('mantém a referência quando o batch só mexe em lastActivityAt, lastText e tokens', () => {
    const before = selectLiveSessionsCore(useAppStore.getState())
    applyBatch([
      {
        ccSessionId: 'cc1',
        status: 'idle',
        lastActivityAt: 2000,
        lastText: 'outra coisa',
        tokens: { output: 20, context: 200 },
      },
    ])
    expect(useAppStore.getState().liveSessions).not.toBe(before)
    expect(selectLiveSessionsCore(useAppStore.getState())).toBe(before)
  })

  it('troca a referência quando status ou attentionReason mudam', () => {
    const before = selectLiveSessionsCore(useAppStore.getState())
    applyBatch([{ ccSessionId: 'cc2', status: 'working', lastActivityAt: 1000 }])
    const after = selectLiveSessionsCore(useAppStore.getState())
    expect(after).not.toBe(before)
    expect(after.find((l) => l.id === 's2')?.status).toBe('working')
  })

  it('troca a referência quando entra uma sessão nova', () => {
    const before = selectLiveSessionsCore(useAppStore.getState())
    useAppStore.setState((s) => ({ liveSessions: [...s.liveSessions, live(4)] }))
    expect(selectLiveSessionsCore(useAppStore.getState())).not.toBe(before)
  })
})

describe('selectLiveActivityById', () => {
  it('ignora lastActivityAt e tokens, mas acompanha lastText e attentionReason', () => {
    const before = selectLiveActivityById(useAppStore.getState())
    applyBatch([
      { ccSessionId: 'cc1', status: 'idle', lastActivityAt: 5000, tokens: { output: 1, context: 2 } },
    ])
    expect(selectLiveActivityById(useAppStore.getState())).toBe(before)
    applyBatch([{ ccSessionId: 'cc1', status: 'idle', lastActivityAt: 6000, lastText: 'nova' }])
    const after = selectLiveActivityById(useAppStore.getState())
    expect(after).not.toBe(before)
    expect(after.get('s1')?.lastText).toBe('nova')
  })
})

describe('reconcileLiveSessions', () => {
  it('devolve a lista anterior quando o snapshot novo tem os mesmos valores', () => {
    const prev = [live(1, { repo: { id: 1, path: '/r', label: 'r' } as never }), live(2)]
    const snapshot = [live(1, { repo: { id: 1, path: '/r', label: 'r' } as never }), live(2)]
    expect(reconcileLiveSessions(prev, snapshot)).toBe(prev)
  })

  it('reaproveita os itens iguais e troca só o que mudou', () => {
    const prev = [live(1), live(2)]
    const next = reconcileLiveSessions(prev, [live(1), live(2, { title: 'renomeada' })])
    expect(next).not.toBe(prev)
    expect(next[0]).toBe(prev[0])
    expect(next[1].title).toBe('renomeada')
  })
})

// Censo: quantas vezes cada forma de assinatura re-renderiza durante 60s de
// streaming no ritmo real do watch global (tick de 500ms, lastActivityAt a cada
// tick; lastText/tokens a cada 4 ticks; 2 mudanças de status).
describe('censo de renders durante streaming', () => {
  it('a lista core e o mapa de atividade não acompanham o tick do stream', () => {
    useAppStore.setState({
      liveSessions: Array.from({ length: 6 }, (_, i) => live(i + 1)),
    })
    const counts = { wholeList: 0, core: 0, activity: 0, oneItemCore: 0 }
    renderHook(() => {
      useAppStore((s) => s.liveSessions)
      counts.wholeList++
    })
    renderHook(() => {
      useLiveSessionsCore()
      counts.core++
    })
    renderHook(() => {
      useLiveActivityById()
      counts.activity++
    })
    renderHook(() => {
      useLiveSessionCore('s5')
      counts.oneItemCore++
    })
    const mounted = { ...counts }

    const TICKS = 120
    // Um act por tick: o batch real chega num evento IPC próprio, não agrupado.
    for (let t = 1; t <= TICKS; t++) {
      act(() => {
        // cc1: idle → working (t=3) → waiting (t=110); cc2 fica idle o tempo todo.
        const cc1Status = t < 3 ? 'idle' : t < 110 ? 'working' : 'waiting'
        applyBatch(
          ['cc1', 'cc2'].map((cc) => ({
            ccSessionId: cc,
            status: cc === 'cc1' ? cc1Status : 'idle',
            lastActivityAt: 1000 + t * 500,
            ...(t % 4 === 0 ? { lastText: `chunk ${t}`, tokens: { output: t, context: 100 + t } } : {}),
          })),
        )
      })
    }
    const renders = Object.fromEntries(
      Object.entries(counts).map(([k, v]) => [k, v - mounted[k as keyof typeof counts]]),
    )
    if (process.env.CENSUS) console.table({ ...renders, ticks: TICKS })

    expect(renders.wholeList).toBe(TICKS)
    expect(renders.core).toBe(2)
    expect(renders.activity).toBe(TICKS / 4)
    expect(renders.oneItemCore).toBe(0)
  })
})
