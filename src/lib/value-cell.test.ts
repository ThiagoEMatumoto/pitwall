import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createValueCell, useCellSelector, useCellValue } from './value-cell'

describe('createValueCell', () => {
  it('set com valor e com função atualiza o get', () => {
    const cell = createValueCell(1)
    cell.set(2)
    expect(cell.get()).toBe(2)
    cell.set((prev) => prev + 10)
    expect(cell.get()).toBe(12)
  })

  it('notifica só quando o valor muda', () => {
    const cell = createValueCell({ n: 1 })
    const listener = vi.fn()
    cell.subscribe(listener)
    cell.set((prev) => prev)
    cell.set(cell.get())
    expect(listener).not.toHaveBeenCalled()
    cell.set({ n: 1 })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('unsubscribe para de notificar', () => {
    const cell = createValueCell(0)
    const listener = vi.fn()
    const off = cell.subscribe(listener)
    off()
    cell.set(1)
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('hooks da célula', () => {
  it('useCellValue re-renderiza a cada valor novo', () => {
    const cell = createValueCell<{ text: string } | null>(null)
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return useCellValue(cell)
    })
    expect(result.current).toBeNull()
    act(() => cell.set({ text: 'a' }))
    expect(result.current).toEqual({ text: 'a' })
    act(() => cell.set({ text: 'b' }))
    expect(result.current).toEqual({ text: 'b' })
    expect(renders).toBe(3)
  })

  it('useCellSelector só re-renderiza quando o recorte muda', () => {
    const cell = createValueCell<{ status: string; text: string } | null>(null)
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return useCellSelector(cell, (a) => a?.status)
    })
    expect(result.current).toBeUndefined()
    act(() => cell.set({ status: 'working', text: 'a' }))
    expect(result.current).toBe('working')
    const afterStatus = renders
    for (const text of ['b', 'c', 'd', 'e']) {
      act(() => cell.set({ status: 'working', text }))
    }
    expect(renders).toBe(afterStatus)
    act(() => cell.set({ status: 'idle', text: 'e' }))
    expect(result.current).toBe('idle')
    expect(renders).toBe(afterStatus + 1)
  })
})
