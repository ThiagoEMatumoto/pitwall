// Ordem do boot no renderer: a intro pinta o 1º frame sozinha, o app monta por
// baixo dela, e só então o restore cria PTYs, xterm e painéis do dockview, numa
// folga do main thread. A intro anima só transform/opacity (compositor), então o
// trabalho do restore não a trava.
let resolveAppMounted: () => void = () => {}
const appMounted = new Promise<void>((resolve) => {
  resolveAppMounted = resolve
})

export function markAppMounted(): void {
  resolveAppMounted()
}

// Teto da espera pela folga: com o main thread ocupado o restore não pode ficar
// esperando indefinidamente.
const IDLE_TIMEOUT_MS = 300

function nextIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS })
    } else {
      setTimeout(resolve, 0)
    }
  })
}

/** Resolve depois que o app montou e o main thread teve uma folga. */
export function whenBootIdle(): Promise<void> {
  return appMounted.then(nextIdle)
}
