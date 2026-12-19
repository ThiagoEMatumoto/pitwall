// Quadros estáveis = N intervalos de rAF seguidos abaixo do limite. No Wayland,
// trabalho longo no processo main (IPC, spawn) ou na GPU para a entrega de
// quadros, e o rAF para junto: esperar quadros estáveis é esperar a janela voltar
// a apresentar no ritmo antes de pôr algo em movimento. O teto garante que nada
// espera para sempre (janela que parou de apresentar quadros).
const STEADY_INTERVAL_MS = 34
const STEADY_RUN = 3

/** Chama `done` uma vez, nos quadros estáveis ou no teto; devolve o cancelamento. */
export function onSteadyFrames(done: () => void, ceilingMs: number, minStableMs = 0): () => void {
  let last: number | null = null
  let run = 0
  let stableSince = 0
  let frame = 0
  let ceiling: ReturnType<typeof setTimeout> | undefined
  let settled = false
  const stop = () => {
    settled = true
    cancelAnimationFrame(frame)
    clearTimeout(ceiling)
  }
  const finish = () => {
    if (settled) return
    stop()
    done()
  }
  const tick = (now: number) => {
    run = last !== null && now - last <= STEADY_INTERVAL_MS ? run + 1 : 0
    if (!run) stableSince = now
    last = now
    if (run >= STEADY_RUN && now - stableSince >= minStableMs) finish()
    else frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  ceiling = setTimeout(finish, ceilingMs)
  return stop
}
