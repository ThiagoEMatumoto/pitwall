import type { PtyDataEvent } from '../../shared/types/ipc'

interface PtyDataIpc {
  on(channel: string, listener: (event: unknown, payload: PtyDataEvent) => void): unknown
  send(channel: string, ...args: unknown[]): void
}

type DataHandler = (data: string) => void

// Um listener de pty:data só, que entrega cada chunk aos handlers da sessão dele.
// O main só manda o pty:data de uma sessão a quem se inscreveu nela: a inscrição
// sai na 1ª entrada da sessão e o cancelamento na última.
export function createPtyDataDispatch(ipc: PtyDataIpc) {
  // Entrada por inscrição, não o handler: o mesmo handler inscrito duas vezes
  // conta duas e precisa de dois cancelamentos.
  const handlers = new Map<string, Set<{ handler: DataHandler }>>()

  // Um reload troca o preload mas não o webContents: as inscrições da carga
  // anterior continuariam no main mandando pty:data para listeners que sumiram.
  ipc.send('pty:subscriptions-reset')

  ipc.on('pty:data', (_e, event) => {
    const entries = handlers.get(event.sessionId)
    if (!entries) return
    for (const entry of entries) {
      // Um terminal que lança não pode cortar a entrega aos outros da mesma sessão.
      try {
        entry.handler(event.data)
      } catch (err) {
        console.error('[pty:data] handler failed', err)
      }
    }
  })

  return {
    // A inscrição sai antes do retorno, síncrona: o Terminal se inscreve antes de
    // pedir o backlog, e o main precisa processar as duas mensagens nessa ordem
    // para que o pendente do coalescer chegue a este renderer antes da resposta.
    onSessionData(sessionId: string, handler: DataHandler): () => void {
      const entry = { handler }
      let entries = handlers.get(sessionId)
      if (!entries) {
        entries = new Set()
        handlers.set(sessionId, entries)
        ipc.send('pty:subscribe', sessionId)
      }
      entries.add(entry)
      const own = entries
      let active = true
      return () => {
        if (!active) return
        active = false
        own.delete(entry)
        if (own.size > 0) return
        handlers.delete(sessionId)
        ipc.send('pty:unsubscribe', sessionId)
      }
    },
  }
}
