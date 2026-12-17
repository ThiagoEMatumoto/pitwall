/** @vitest-environment node */
import { describe, expect, it, vi } from 'vitest'
import type { PtyDataEvent } from '../../shared/types/ipc'
import { createPtyDataDispatch } from './pty-data-dispatch'

function fakeIpc() {
  const listeners: Array<{ channel: string; fn: (event: unknown, e: PtyDataEvent) => void }> = []
  const sends: Array<[string, ...unknown[]]> = []
  return {
    listeners,
    sends,
    on: (channel: string, fn: (event: unknown, e: PtyDataEvent) => void) => {
      listeners.push({ channel, fn })
    },
    send: (channel: string, ...args: unknown[]) => {
      sends.push([channel, ...args])
    },
    emit: (e: PtyDataEvent) => {
      for (const l of listeners) if (l.channel === 'pty:data') l.fn({}, e)
    },
  }
}

const subscriptionSends = (ipc: ReturnType<typeof fakeIpc>) =>
  ipc.sends.filter(([channel]) => channel !== 'pty:subscriptions-reset')

describe('dispatch do pty:data por sessão', () => {
  it('na criação limpa as inscrições do webContents e registra um listener só', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)
    expect(ipc.sends).toEqual([['pty:subscriptions-reset']])

    dispatch.onSessionData('s1', () => {})
    dispatch.onSessionData('s2', () => {})
    dispatch.onSessionData('s1', () => {})

    expect(ipc.listeners.map((l) => l.channel)).toEqual(['pty:data'])
  })

  it('inscreve antes de retornar, uma vez por sessão', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)

    dispatch.onSessionData('s1', () => {})
    expect(subscriptionSends(ipc)).toEqual([['pty:subscribe', 's1']])

    dispatch.onSessionData('s1', () => {})
    expect(subscriptionSends(ipc)).toEqual([['pty:subscribe', 's1']])
  })

  it('só cancela no main quando sai o último handler da sessão', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)
    const offA = dispatch.onSessionData('s1', () => {})
    const offB = dispatch.onSessionData('s1', () => {})

    offA()
    expect(subscriptionSends(ipc)).toEqual([['pty:subscribe', 's1']])

    offB()
    expect(subscriptionSends(ipc)).toEqual([
      ['pty:subscribe', 's1'],
      ['pty:unsubscribe', 's1'],
    ])
  })

  it('cancelar duas vezes não desconta outro handler', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)
    const got: string[] = []
    const offA = dispatch.onSessionData('s1', () => {})
    dispatch.onSessionData('s1', (d) => got.push(d))

    offA()
    offA()
    ipc.emit({ sessionId: 's1', data: 'x' })

    expect(got).toEqual(['x'])
    expect(subscriptionSends(ipc)).toEqual([['pty:subscribe', 's1']])
  })

  it('o mesmo handler inscrito duas vezes precisa de dois cancelamentos', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)
    const handler = () => {}
    const off1 = dispatch.onSessionData('s1', handler)
    const off2 = dispatch.onSessionData('s1', handler)

    off1()
    expect(subscriptionSends(ipc)).toEqual([['pty:subscribe', 's1']])
    off2()
    expect(subscriptionSends(ipc).at(-1)).toEqual(['pty:unsubscribe', 's1'])
  })

  it('entrega cada chunk só aos handlers da sessão dele', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)
    const s1: string[] = []
    const s1bis: string[] = []
    const s2: string[] = []
    dispatch.onSessionData('s1', (d) => s1.push(d))
    dispatch.onSessionData('s1', (d) => s1bis.push(d))
    dispatch.onSessionData('s2', (d) => s2.push(d))

    ipc.emit({ sessionId: 's1', data: 'a' })
    ipc.emit({ sessionId: 's2', data: 'b' })
    ipc.emit({ sessionId: 's3', data: 'ninguém' })

    expect(s1).toEqual(['a'])
    expect(s1bis).toEqual(['a'])
    expect(s2).toEqual(['b'])
  })

  it('reinscreve a sessão depois que ela ficou sem handlers', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)
    const got: string[] = []
    const off = dispatch.onSessionData('s1', () => {})
    off()
    dispatch.onSessionData('s1', (d) => got.push(d))
    off()

    ipc.emit({ sessionId: 's1', data: 'x' })

    expect(got).toEqual(['x'])
    expect(subscriptionSends(ipc)).toEqual([
      ['pty:subscribe', 's1'],
      ['pty:unsubscribe', 's1'],
      ['pty:subscribe', 's1'],
    ])
  })

  it('um handler que lança não corta a entrega aos outros da mesma sessão', () => {
    const ipc = fakeIpc()
    const dispatch = createPtyDataDispatch(ipc)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const got: string[] = []
    dispatch.onSessionData('s1', () => {
      throw new Error('boom')
    })
    dispatch.onSessionData('s1', (data) => got.push(data))

    ipc.emit({ sessionId: 's1', data: 'abc' })

    expect(got).toEqual(['abc'])
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })
})
