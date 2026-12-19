// Somente a descoberta autenticada das ferramentas na sessão correta libera
// os vínculos. Abrir o terminal permite resolver login e confiança nessa espera.
type Finish = (error?: Error) => void
const waiting = new Map<string, { ready: () => void; cancel: () => void }>()

export function markBatonReady(sessionId: string): void {
  waiting.get(sessionId)?.ready()
}

// Remove a espera ANTES de encerrar a PTY. Um cancelamento que chega depois
// do tools/list jamais encerra uma sessão que já assumiu a equipe.
export function cancelBatonConnection(sessionId: string): boolean {
  const entry = waiting.get(sessionId)
  if (!entry) return false
  entry.cancel()
  return true
}

export function waitForBatonClient(sessionId: string, isRunning: () => boolean): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const finish: Finish = (error) => {
      waiting.delete(sessionId)
      clearTimeout(deadline)
      clearInterval(exitCheck)
      if (error) reject(error)
      else resolve()
    }
    function exited() {
      return new Error(
        'A nova sessão encerrou antes de conectar ao Pitwall. Os vínculos foram preservados.',
      )
    }
    const exitCheck = setInterval(() => {
      if (!isRunning()) finish(exited())
    }, 250)
    const deadline = setTimeout(
      () =>
        finish(
          new Error(
            'O MCP não conectou em 5 minutos. A sessão original mantém a equipe. A nova sessão ficou aberta sem os vínculos.',
          ),
        ),
      5 * 60_000,
    )
    waiting.set(sessionId, {
      ready: () => finish(isRunning() ? undefined : exited()),
      cancel: () =>
        finish(new Error('Transferência cancelada. A equipe continua na sessão original.')),
    })
    if (!isRunning()) finish(exited())
  })
}
