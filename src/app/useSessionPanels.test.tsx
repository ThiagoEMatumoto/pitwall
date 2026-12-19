import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSessionPanels } from './useSessionPanels'

function viewport(width: number) {
  const target = new EventTarget()
  const media = Object.assign(target, { matches: width <= 1024 })
  vi.stubGlobal('matchMedia', (query: string) => {
    expect(query).toBe('(max-width: 1024px)')
    return media
  })
  return (next: number) => act(() => {
    media.matches = next <= 1024
    target.dispatchEvent(new Event('change'))
  })
}

describe('laterais em sessões', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('recolhe em 900 px e permite abrir cada lateral separadamente', () => {
    const resize = viewport(1440)
    const { result } = renderHook(() => useSessionPanels(true))
    expect(result.current).toBeNull()
    resize(900)
    expect(result.current?.navigation.collapsed).toBe(true)
    expect(result.current?.projects.collapsed).toBe(true)
    act(() => result.current!.projects.toggle())
    expect(result.current?.projects.collapsed).toBe(false)
    expect(result.current?.navigation.collapsed).toBe(true)
    act(() => result.current!.navigation.toggle())
    expect(result.current?.navigation.collapsed).toBe(false)
    expect(result.current?.projects.collapsed).toBe(false)
    resize(1440)
    expect(result.current).toBeNull()
    resize(900)
    expect(result.current?.navigation.collapsed).toBe(true)
    expect(result.current?.projects.collapsed).toBe(true)
  })

  it('devolve o controle às preferências fora da sessão', () => {
    viewport(900)
    const { result, rerender } = renderHook((active) => useSessionPanels(active), {
      initialProps: false,
    })
    expect(result.current).toBeNull()
    rerender(true)
    act(() => result.current!.projects.toggle())
    rerender(false)
    expect(result.current).toBeNull()
    rerender(true)
    expect(result.current?.projects.collapsed).toBe(true)
  })
})
