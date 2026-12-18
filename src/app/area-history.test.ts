import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/ipc', () => {
  const api = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) })
  return new Proxy({}, { get: () => api })
})

import { useAppStore } from '@/store/appStore'
import {
  AREA_HISTORY_LIMIT,
  goBackArea,
  goForwardArea,
  pushArea,
  startAreaHistory,
  stepArea,
  useAreaHistoryStore,
} from './area-history'

describe('pushArea / stepArea', () => {
  it('empilha áreas novas e corta o "avançar" quando a navegação diverge', () => {
    let h = pushArea({ entries: [], index: -1 }, 'overview')
    h = pushArea(h, 'tasks')
    h = pushArea(h, 'metrics')
    h = stepArea(h, -1)!
    h = pushArea(h, 'design')
    expect(h).toEqual({ entries: ['overview', 'tasks', 'design'], index: 2 })
  })

  it('a área que já está no cursor não empilha (eco do voltar/avançar)', () => {
    const h = { entries: ['overview', 'tasks'] as const, index: 0 }
    const same = { entries: [...h.entries], index: h.index }
    expect(pushArea(same, 'overview')).toBe(same)
  })

  it('não anda para fora das pontas', () => {
    const h = { entries: ['overview' as const], index: 0 }
    expect(stepArea(h, -1)).toBeNull()
    expect(stepArea(h, 1)).toBeNull()
  })

  it('guarda no máximo AREA_HISTORY_LIMIT entradas', () => {
    let h = { entries: [] as ('tasks' | 'metrics')[], index: -1 }
    for (let i = 0; i < AREA_HISTORY_LIMIT + 10; i++) h = pushArea(h, i % 2 ? 'tasks' : 'metrics')
    expect(h.entries).toHaveLength(AREA_HISTORY_LIMIT)
    expect(h.index).toBe(AREA_HISTORY_LIMIT - 1)
  })
})

describe('histórico ligado ao appStore', () => {
  let stop: () => void
  beforeEach(() => {
    useAreaHistoryStore.setState({ entries: [], index: -1 })
    useAppStore.setState({ area: 'overview' })
    stop = startAreaHistory()
  })
  afterEach(() => stop())

  it('segue as trocas de área e volta/avança sem empilhar', () => {
    useAppStore.getState().setArea('tasks')
    useAppStore.getState().setArea('metrics')

    goBackArea()
    expect(useAppStore.getState().area).toBe('tasks')
    goBackArea()
    expect(useAppStore.getState().area).toBe('overview')
    goBackArea()
    expect(useAppStore.getState().area).toBe('overview')

    goForwardArea()
    goForwardArea()
    expect(useAppStore.getState().area).toBe('metrics')
    expect(useAreaHistoryStore.getState()).toEqual({
      entries: ['overview', 'tasks', 'metrics'],
      index: 2,
    })
  })

  it('trocar de área depois de voltar descarta o "avançar"', () => {
    useAppStore.getState().setArea('tasks')
    useAppStore.getState().setArea('metrics')
    goBackArea()
    useAppStore.getState().setArea('design')
    expect(useAreaHistoryStore.getState()).toEqual({
      entries: ['overview', 'tasks', 'design'],
      index: 2,
    })
    goForwardArea()
    expect(useAppStore.getState().area).toBe('design')
  })
})
