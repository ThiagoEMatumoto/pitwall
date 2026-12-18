import { describe, expect, it } from 'vitest'
import { motherOfChildMap } from '@/features/sessions/conversation-hierarchy'
import { needsAction, orderPista, type PistaOrder } from './order'

type S = { id: string; ccSessionId: string; status: string }
const s = (id: string, status = 'idle'): S => ({ id, ccSessionId: `cc-${id}`, status })
// O vínculo mãe → filha sai do mesmo produtor do app (motherOfChildMap sobre os
// nós do grafo), não de um mapa montado à mão.
const links = (pairs: [child: string, mother: string][]) =>
  motherOfChildMap(
    pairs.map(([sessionId, hierarchyMotherId]) => ({ sessionId, hierarchyMotherId })),
  )

const ids = (o: PistaOrder<S>) => ({
  attention: o.attention.map((e) => e.item.id),
  pinned: o.pinned.map((e) => e.item.id),
  mothers: o.mothers.map((e) => e.item.id),
  rest: o.rest.map((e) => e.item.id),
})

describe('needsAction', () => {
  it('só "Sua vez" pede ação (o status da sessão viva ainda não tem erro)', () => {
    expect(
      ['waiting', 'working', 'starting', 'idle', 'ended'].filter((st) => needsAction(s('x', st))),
    ).toEqual(['waiting'])
  })
})

describe('orderPista', () => {
  it('pede ação → fixadas (ordem do pino) → mães (ordem da marcação) → resto (ordem de chegada)', () => {
    const o = orderPista({
      sessions: [s('r1'), s('m2'), s('p2'), s('w', 'waiting'), s('m1'), s('p1'), s('r2')],
      pinnedIds: ['p1', 'p2'],
      motherPinKeys: ['cc-m1', 'cc-m2'],
      motherOfChild: new Map(),
    })
    expect(ids(o)).toEqual({
      attention: ['w'],
      pinned: ['p1', 'p2'],
      mothers: ['m1', 'm2'],
      rest: ['r1', 'r2'],
    })
  })

  it('fixada que também é mãe marcada fica nas fixadas; pino de sessão ausente não conta', () => {
    const o = orderPista({
      sessions: [s('a'), s('b')],
      pinnedIds: ['sumida', 'b'],
      motherPinKeys: ['cc-b', 'cc-a'],
      motherOfChild: new Map(),
    })
    expect(ids(o)).toEqual({ attention: [], pinned: ['b'], mothers: ['a'], rest: [] })
  })

  it('a filha quieta segue a mãe na faixa dela; a que pede ação vai para a frente, como raiz', () => {
    const o = orderPista({
      sessions: [s('outra'), s('mae'), s('quieta'), s('pede', 'waiting')],
      pinnedIds: [],
      motherPinKeys: ['cc-mae'],
      motherOfChild: links([
        ['quieta', 'mae'],
        ['pede', 'mae'],
      ]),
    })
    expect(ids(o)).toEqual({
      attention: ['pede'],
      pinned: [],
      mothers: ['mae', 'quieta'],
      rest: ['outra'],
    })
    expect(o.attention[0].depth).toBe(0)
    expect(o.mothers.map((e) => e.depth)).toEqual([0, 1])
  })

  it('filha fixada sai de baixo da mãe e vai para as fixadas', () => {
    const o = orderPista({
      sessions: [s('mae'), s('filha')],
      pinnedIds: ['filha'],
      motherPinKeys: [],
      motherOfChild: links([['filha', 'mae']]),
    })
    expect(ids(o)).toEqual({ attention: [], pinned: ['filha'], mothers: [], rest: ['mae'] })
  })

  it('mãe e filha pedindo ação: a filha logo depois da mãe, as duas na frente', () => {
    const o = orderPista({
      sessions: [s('x'), s('filha', 'waiting'), s('mae', 'waiting')],
      pinnedIds: [],
      motherPinKeys: [],
      motherOfChild: links([['filha', 'mae']]),
    })
    expect(o.attention.map((e) => [e.item.id, e.depth])).toEqual([
      ['mae', 0],
      ['filha', 1],
    ])
    expect(ids(o).rest).toEqual(['x'])
  })

  it('mãe que carrega filha sem aba pedindo ação anda para a frente', () => {
    const o = orderPista({
      sessions: [s('a'), s('mae')],
      pinnedIds: [],
      motherPinKeys: [],
      motherOfChild: new Map(),
      carriers: new Set(['mae']),
    })
    expect(ids(o)).toEqual({ attention: ['mae'], pinned: [], mothers: [], rest: ['a'] })
  })

  it('ninguém pedindo ação: sem pular, a ordem de chegada', () => {
    const sessions = [s('a', 'working'), s('b'), s('c', 'starting')]
    const o = orderPista({ sessions, pinnedIds: [], motherPinKeys: [], motherOfChild: new Map() })
    expect(ids(o).rest).toEqual(['a', 'b', 'c'])
  })
})
