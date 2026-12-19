import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onSteadyFrames } from './steady-frames'

let frames: FrameRequestCallback[] = []

function frameAt(now: number): void {
  const due = frames
  frames = []
  due.forEach((cb) => cb(now))
}

beforeEach(() => {
  frames = []
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames = []
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('onSteadyFrames', () => {
  it('libera depois de 3 intervalos curtos seguidos', () => {
    const done = vi.fn()
    onSteadyFrames(done, 1000)
    ;[0, 16, 33, 49].forEach(frameAt)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('um quadro atrasado zera a contagem', () => {
    const done = vi.fn()
    onSteadyFrames(done, 1000)
    ;[0, 16, 33, 150, 166, 183].forEach(frameAt)
    expect(done).not.toHaveBeenCalled()
    frameAt(199)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('em 240 Hz, espera a janela estabilizar e reinicia a janela após travar', () => {
    const done = vi.fn()
    onSteadyFrames(done, 400, 80)
    ;[0, 4, 8, 12, 16, 100, 116, 132, 148, 164].forEach(frameAt)
    expect(done).not.toHaveBeenCalled()
    frameAt(180)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('sem quadros, o teto libera uma vez só', () => {
    const done = vi.fn()
    onSteadyFrames(done, 300)
    vi.advanceTimersByTime(300)
    expect(done).toHaveBeenCalledTimes(1)
    ;[400, 416, 433, 449].forEach(frameAt)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('cancelado, não chama nada', () => {
    const done = vi.fn()
    const cancel = onSteadyFrames(done, 300)
    cancel()
    vi.advanceTimersByTime(300)
    expect(done).not.toHaveBeenCalled()
  })
})
