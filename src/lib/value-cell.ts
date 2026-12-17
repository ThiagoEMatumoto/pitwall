import { useSyncExternalStore } from 'react'

// Um valor mutável que componentes assinam sem que o dono dele re-renderize: o dono
// escreve com set(), e só quem lê com os hooks abaixo acorda. Serve para estado que
// muda a cada evento mas que o dono quase não lê (ele assina só um recorte primitivo).
export interface ValueCell<T> {
  get(): T
  set(next: T | ((prev: T) => T)): void
  subscribe(listener: () => void): () => void
}

export function createValueCell<T>(initial: T): ValueCell<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(value) : next
      if (Object.is(resolved, value)) return
      value = resolved
      listeners.forEach((listener) => listener())
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export function useCellValue<T>(cell: ValueCell<T>): T {
  return useSyncExternalStore(cell.subscribe, cell.get)
}

// O selector roda a cada render e a cada set: tem de devolver um primitivo ou um valor
// estável, senão o useSyncExternalStore vê um snapshot novo toda vez e entra em loop.
export function useCellSelector<T, S>(cell: ValueCell<T>, selector: (value: T) => S): S {
  return useSyncExternalStore(cell.subscribe, () => selector(cell.get()))
}
