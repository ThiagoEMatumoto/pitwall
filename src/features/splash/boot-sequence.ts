// Ordem do boot no renderer: a intro roda sozinha, o app monta quando ela
// termina, e só depois que ela sai o restore cria PTYs, xterm e painéis do
// dockview, numa folga do main thread. Spawn e IPC pesados no processo main param
// a entrega de quadros no Wayland: dentro da intro ou do fade, viram tranco.
let resolveBootSettled: () => void = () => {}
const bootSettled = new Promise<void>((resolve) => {
  resolveBootSettled = resolve
})

/** App montado e intro fora da tela (ou sem intro). */
export function markBootSettled(): void {
  resolveBootSettled()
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

/** Resolve com o app montado, a intro fora e uma folga do main thread. */
export function whenBootIdle(): Promise<void> {
  return bootSettled.then(nextIdle)
}
