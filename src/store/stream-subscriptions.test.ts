import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LiveSessionInfo } from '../../shared/types/ipc'

vi.stubGlobal('api', new Proxy({}, { get: () => new Proxy({}, { get: () => () => undefined }) }))

const { useAppStore } = await import('./appStore')
const { useSessionFeatureStore } = await import('./sessionFeatureStore')
const { useFeatureLiveSessions } = await import('../features/features/useFeatureLiveSessions')
const { useWaitingCount } = await import('../features/session-switcher/useWaitingCount')
const { useVisibleLiveSessions } = await import('../features/session-switcher/useGlobalSessions')

afterEach(cleanup)

it('streaming: badges ignore volatile updates while transcript readers stay current', () => {
  const liveSessions: LiveSessionInfo[] = ['a', 'b'].map((id) => ({
    id,
    ccSessionId: id,
    name: null,
    title: null,
    status: 'working',
    repo: null,
    projectName: null,
    projectIcon: null,
    projectColor: null,
    lastActivityAt: 0,
    lastText: null,
  }))
  useAppStore.setState({ liveSessions })
  useSessionFeatureStore.setState({
    bySessionId: { a: 'feature', b: 'feature' },
    hydrate: async () => {},
  })
  const renders = { waiting: 0, features: 0, full: 0 }
  renderHook(() => {
    renders.waiting++
    return useWaitingCount()
  })
  const features = renderHook(() => {
    renders.features++
    return useFeatureLiveSessions()
  })
  const full = renderHook(() => {
    renders.full++
    return useVisibleLiveSessions()
  })
  expect(features.result.current.get('feature')).toBe(2)
  renders.waiting = renders.features = renders.full = 0
  for (let turn = 1; turn <= 200; turn++) {
    act(() => {
      useAppStore.setState({
        liveSessions: liveSessions.map((s) => ({
          ...s,
          lastActivityAt: 300 * turn,
          lastText: 'output ' + turn,
          tokens: { output: turn, context: 1000 + turn },
        })),
      })
    })
  }
  expect(full.result.current[0].lastText).toBe('output 200')
  expect(renders).toEqual({ waiting: 0, features: 0, full: 200 })
  act(() => {
    useAppStore.setState({ liveSessions: [liveSessions[0]] })
  })
  expect(features.result.current.get('feature')).toBe(1)
  expect(renders.waiting).toBe(1)
})
