/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const seam = vi.hoisted(() => ({
  events: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  perfOut: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => void) => {
      seam.events.set(channel, fn)
    },
  },
}))
vi.mock('../services/perf-probe', () => ({ perfOut: seam.perfOut }))

import { createPtyDataRouter, registerPtyDataRouterIpc, type PtyDataRouter } from './pty-data-router'

function fakeWc() {
  let onDestroyed: (() => void) | null = null
  const wc = {
    destroyed: false,
    watchers: 0,
    sent: [] as Array<{ channel: string; payload: unknown }>,
    send(channel: string, payload: unknown) {
      wc.sent.push({ channel, payload })
    },
    isDestroyed: () => wc.destroyed,
    once(_event: 'destroyed', fn: () => void) {
      wc.watchers += 1
      onDestroyed = fn
    },
    destroy() {
      wc.destroyed = true
      onDestroyed?.()
    },
  }
  return wc
}

const dataOf = (wc: ReturnType<typeof fakeWc>) =>
  wc.sent.map((s) => (s.payload as { sessionId: string; data: string }).data)

describe('pty-data-router', () => {
  let router: PtyDataRouter

  beforeEach(() => {
    router = createPtyDataRouter()
    seam.perfOut.mockClear()
  })

  it('manda o pty:data de uma sessão só para quem se inscreveu nela', () => {
    const a = fakeWc()
    const b = fakeWc()
    router.subscribe(a, 's1')
    router.subscribe(b, 's2')

    router.send({ sessionId: 's1', data: 'um' })
    router.send({ sessionId: 's2', data: 'dois' })

    expect(a.sent).toEqual([{ channel: 'pty:data', payload: { sessionId: 's1', data: 'um' } }])
    expect(dataOf(b)).toEqual(['dois'])
  })

  it('sem inscritos não envia nada nem conta envio', () => {
    const a = fakeWc()
    router.subscribe(a, 's1')

    router.send({ sessionId: 'sem-terminal', data: 'x' })

    expect(a.sent).toEqual([])
    expect(seam.perfOut).not.toHaveBeenCalled()
  })

  it('conta um envio por chunk entregue, como o broadcast fazia', () => {
    router.subscribe(fakeWc(), 's1')
    router.subscribe(fakeWc(), 's1')

    router.send({ sessionId: 's1', data: 'x' })

    expect(seam.perfOut).toHaveBeenCalledTimes(1)
    expect(seam.perfOut).toHaveBeenCalledWith('pty:data')
  })

  it('unsubscribe tira só aquela sessão daquele webContents', () => {
    const a = fakeWc()
    const b = fakeWc()
    router.subscribe(a, 's1')
    router.subscribe(a, 's2')
    router.subscribe(b, 's1')

    router.unsubscribe(a, 's1')
    router.send({ sessionId: 's1', data: 'x' })
    router.send({ sessionId: 's2', data: 'y' })

    expect(dataOf(a)).toEqual(['y'])
    expect(dataOf(b)).toEqual(['x'])
  })

  it('reset tira o webContents de todas as sessões', () => {
    const a = fakeWc()
    const b = fakeWc()
    router.subscribe(a, 's1')
    router.subscribe(a, 's2')
    router.subscribe(b, 's2')

    router.reset(a)
    router.send({ sessionId: 's1', data: 'x' })
    router.send({ sessionId: 's2', data: 'y' })

    expect(a.sent).toEqual([])
    expect(dataOf(b)).toEqual(['y'])
  })

  it('webContents destruído sai de todas as sessões; o aviso é registrado uma vez', () => {
    const a = fakeWc()
    router.subscribe(a, 's1')
    router.subscribe(a, 's2')
    router.subscribe(a, 's1')
    expect(a.watchers).toBe(1)

    a.destroy()
    a.destroyed = false
    router.send({ sessionId: 's1', data: 'x' })
    router.send({ sessionId: 's2', data: 'y' })

    expect(a.sent).toEqual([])
  })

  it('webContents já destruído é ignorado no envio e na inscrição', () => {
    const vivo = fakeWc()
    const morto = fakeWc()
    router.subscribe(vivo, 's1')
    router.subscribe(morto, 's1')
    morto.destroyed = true
    const tarde = fakeWc()
    tarde.destroyed = true
    router.subscribe(tarde, 's2')

    expect(() => router.send({ sessionId: 's1', data: 'x' })).not.toThrow()
    router.send({ sessionId: 's2', data: 'y' })

    expect(dataOf(vivo)).toEqual(['x'])
    expect(morto.sent).toEqual([])
    expect(tarde.sent).toEqual([])
    expect(tarde.watchers).toBe(0)
  })

  it('os canais de inscrição agem sobre o remetente e ignoram sessionId que não é string', () => {
    registerPtyDataRouterIpc(router)
    const a = fakeWc()
    const call = (channel: string, ...args: unknown[]) => seam.events.get(channel)!({ sender: a }, ...args)

    call('pty:subscribe', 7)
    call('pty:subscribe', undefined)
    router.send({ sessionId: '7', data: 'nada' })
    expect(a.sent).toEqual([])

    call('pty:subscribe', 's1')
    call('pty:subscribe', 's2')
    router.send({ sessionId: 's1', data: 'x' })
    call('pty:unsubscribe', 's1')
    call('pty:unsubscribe', 42)
    router.send({ sessionId: 's1', data: 'perdido' })
    router.send({ sessionId: 's2', data: 'y' })
    call('pty:subscriptions-reset')
    router.send({ sessionId: 's2', data: 'depois do reset' })

    expect(dataOf(a)).toEqual(['x', 'y'])
  })
})
