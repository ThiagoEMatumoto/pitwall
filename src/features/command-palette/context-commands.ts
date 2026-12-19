import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import type { LucideIcon } from 'lucide-react'

export interface ContextCommand {
  label: string
  icon: LucideIcon
  danger?: boolean
  run: () => void
}

interface Context {
  id: string
  group: string
  commands: ContextCommand[]
}

// A Room só abre um item por vez. Nunca reaproveitar o callback de um item que saiu da fila.
export const useCommandContext = create<{ current: Context | null }>(() => ({ current: null }))

export function useRegisterCommands(current: Context | null) {
  useLayoutEffect(() => {
    if (!current) return
    useCommandContext.setState({ current })
    return () => {
      if (useCommandContext.getState().current === current) {
        useCommandContext.setState({ current: null })
      }
    }
  }, [current])
}
