// A live shell is not proof the client has connected. Only the authenticated
// MCP endpoint for this successor can satisfy a pending team transfer.
const waiting = new Map<string, () => void>()

export function markBatonReady(sessionId: string): void {
  waiting.get(sessionId)?.()
}

export function waitForBatonClient(sessionId: string, isRunning: () => boolean): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    function finish(error?: Error) {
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
            'A nova sessão não conectou ao MCP em 30 s. A equipe continua na sessão original. Verifique o login e a confiança no projeto antes de tentar novamente.',
          ),
        ),
      30_000,
    )
    waiting.set(sessionId, () => finish(isRunning() ? undefined : exited()))
    if (!isRunning()) finish(exited())
  })
}
