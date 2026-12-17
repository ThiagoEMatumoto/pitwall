import { ipcMain } from 'electron'
import { perfOut } from '../services/perf-probe'
import type { PtyDataEvent } from '../../../shared/types/ipc'

// O pedaço do WebContents que o roteamento usa.
export interface PtyDataTarget {
  send(channel: string, payload: unknown): void
  isDestroyed(): boolean
  once(event: 'destroyed', listener: () => void): unknown
}

export interface PtyDataRouter {
  send(e: PtyDataEvent): void
  subscribe(wc: PtyDataTarget, sessionId: string): void
  unsubscribe(wc: PtyDataTarget, sessionId: string): void
  reset(wc: PtyDataTarget): void
}

// O pty:data de cada sessão vai só para os webContents com um terminal dela
// aberto. Em broadcast, cada chunk era serializado para todas as janelas e
// passava por todos os terminais montados, e as sessões sem terminal (filhas em
// background) mandavam IPC para ninguém.
export function createPtyDataRouter(): PtyDataRouter {
  const subscribers = new Map<string, Set<PtyDataTarget>>()
  const watched = new WeakSet<PtyDataTarget>()

  const unsubscribe = (wc: PtyDataTarget, sessionId: string): void => {
    const targets = subscribers.get(sessionId)
    if (!targets) return
    targets.delete(wc)
    if (targets.size === 0) subscribers.delete(sessionId)
  }

  const reset = (wc: PtyDataTarget): void => {
    for (const sessionId of [...subscribers.keys()]) unsubscribe(wc, sessionId)
  }

  return {
    send(e) {
      const targets = subscribers.get(e.sessionId)
      if (!targets) return
      let delivered = false
      for (const wc of targets) {
        if (wc.isDestroyed()) {
          targets.delete(wc)
          continue
        }
        wc.send('pty:data', e)
        delivered = true
      }
      if (targets.size === 0) subscribers.delete(e.sessionId)
      if (delivered) perfOut('pty:data')
    },
    subscribe(wc, sessionId) {
      if (wc.isDestroyed()) return
      if (!watched.has(wc)) {
        watched.add(wc)
        wc.once('destroyed', () => reset(wc))
      }
      const targets = subscribers.get(sessionId) ?? new Set<PtyDataTarget>()
      targets.add(wc)
      subscribers.set(sessionId, targets)
    },
    unsubscribe,
    reset,
  }
}

export const ptyDataRouter = createPtyDataRouter()

export function registerPtyDataRouterIpc(router: PtyDataRouter = ptyDataRouter): void {
  ipcMain.on('pty:subscribe', (e, sessionId: unknown) => {
    if (typeof sessionId === 'string') router.subscribe(e.sender, sessionId)
  })
  ipcMain.on('pty:unsubscribe', (e, sessionId: unknown) => {
    if (typeof sessionId === 'string') router.unsubscribe(e.sender, sessionId)
  })
  ipcMain.on('pty:subscriptions-reset', (e) => router.reset(e.sender))
}
