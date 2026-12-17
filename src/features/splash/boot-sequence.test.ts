import { beforeEach, describe, expect, it, vi } from 'vitest'

type Seq = typeof import('./boot-sequence')
let seq: Seq

beforeEach(async () => {
  vi.resetModules()
  seq = await import('./boot-sequence')
})

describe('boot-sequence', () => {
  it('o restore não começa antes de o app montar e a intro sair', async () => {
    const idle = vi.fn()
    void seq.whenBootIdle().then(idle)
    await new Promise((r) => setTimeout(r, 20))
    expect(idle).not.toHaveBeenCalled()

    seq.markBootSettled()
    await vi.waitFor(() => expect(idle).toHaveBeenCalledTimes(1))
  })

  it('espera a folga do main thread, com teto', async () => {
    const ric = vi.fn((cb: () => void, _opts: { timeout: number }) => setTimeout(cb, 0))
    vi.stubGlobal('requestIdleCallback', ric)
    try {
      seq.markBootSettled()
      await seq.whenBootIdle()
      expect(ric).toHaveBeenCalledWith(expect.any(Function), { timeout: 300 })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
