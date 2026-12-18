import { describe, expect, it } from 'vitest'
import type { AttentionItem } from '@/features/session-switcher/attention-queue'
import type { LiveSessionCore } from '@/store/live-session-selectors'
import {
  attentionActionLabel,
  attentionKindLabel,
  buildTowerRows,
  fmtElapsed,
  speechLines,
  taskFlag,
  TOWER_STATE_LABEL,
} from './tower-model'

// A ordem contra a fila REAL (projeção do main) está em HomeHero.test.tsx; aqui
// só as regras locais da torre: aninhamento, ended fora, falha vira erro.

function session(id: string, status: LiveSessionCore['status']): LiveSessionCore {
  return {
    id,
    ccSessionId: `cc-${id}`,
    name: null,
    title: id,
    status,
    repo: null,
    projectName: 'pitwall',
    projectIcon: null,
    projectColor: null,
  }
}

function queued(sessionId: string, over: Partial<AttentionItem> = {}): AttentionItem {
  return {
    key: `session:${sessionId}`,
    kind: 'session',
    sessionId,
    ccSessionId: `cc-${sessionId}`,
    projectName: 'pitwall',
    title: sessionId,
    reason: 'waiting',
    since: 0,
    liveStatus: 'waiting',
    projectedKind: 'session_menu',
    ...over,
  }
}

describe('buildTowerRows', () => {
  it('fila primeiro (na ordem dela), depois andando, depois paradas; ended fica fora', () => {
    const rows = buildTowerRows({
      queue: [queued('W2'), queued('W1')],
      sessions: [
        session('I', 'idle'),
        session('R', 'working'),
        session('W1', 'waiting'),
        session('W2', 'waiting'),
        session('E', 'ended'),
        session('S', 'starting'),
      ],
      nodes: [],
    })
    expect(rows.map((r) => [r.sessionId, r.state])).toEqual([
      ['W2', 'your-turn'],
      ['W1', 'your-turn'],
      ['R', 'running'],
      ['S', 'running'],
      ['I', 'idle'],
    ])
  })

  it('filha logo abaixo da mãe, marcada; a mãe ganha o papel', () => {
    const rows = buildTowerRows({
      queue: [],
      sessions: [session('KID', 'working'), session('OTHER', 'working'), session('MOM', 'working')],
      nodes: [
        { sessionId: 'KID', hierarchyMotherId: 'MOM' },
        { sessionId: 'MOM', hierarchyMotherId: null, hierarchyChildCount: 1 },
      ],
    })
    expect(rows.map((r) => [r.sessionId, r.nested, r.role])).toEqual([
      ['OTHER', false, null],
      ['MOM', false, 'mãe'],
      ['KID', true, 'filha'],
    ])
  })

  it('filha que falhou ou PTY órfã é ERRO; pergunta da equipe é sua vez', () => {
    const crew = (handoffId: string, projectedKind: AttentionItem['projectedKind']) =>
      queued(handoffId, { key: `crew:${handoffId}`, kind: 'crew', sessionId: null, projectedKind })
    const rows = buildTowerRows({
      queue: [crew('h1', 'child_failed'), crew('h2', 'pty_orphan'), crew('h3', 'child_question')],
      sessions: [],
      nodes: [],
    })
    expect(rows.map((r) => r.state)).toEqual(['error', 'error', 'your-turn'])
    expect(rows.every((r) => r.role === 'filha' && r.nested)).toBe(true)
  })
})

describe('rótulos de estado', () => {
  it('todo estado tem texto', () => {
    expect(TOWER_STATE_LABEL).toEqual({
      'your-turn': 'SUA VEZ',
      error: 'ERRO',
      running: 'ANDANDO',
      idle: 'OCIOSO',
    })
  })

  it('verbo do botão segue o motivo; sem motivo, o tipo do item explica', () => {
    expect(attentionActionLabel({ detail: 'plan' })).toBe('Revisar plano')
    expect(attentionActionLabel({ detail: 'question' })).toBe('Responder')
    expect(attentionActionLabel({ detail: undefined })).toBe('Abrir')
    expect(attentionKindLabel({ projectedKind: 'child_failed' })).toBe('Falhou')
    expect(attentionKindLabel({ projectedKind: undefined })).toBe('Aguardando você')
  })
})

describe('fmtElapsed', () => {
  it('sem marca de tempo é "—"', () => {
    expect(fmtElapsed(null, 1_000)).toBe('—')
  })

  it('agora / min / h / d', () => {
    const now = 10 * 24 * 60 * 60 * 1000
    expect(fmtElapsed(now - 30_000, now)).toBe('agora')
    expect(fmtElapsed(now - 6 * 60_000, now)).toBe('6 min')
    expect(fmtElapsed(now - 3 * 60 * 60_000, now)).toBe('3 h')
    expect(fmtElapsed(now - 2 * 24 * 60 * 60_000, now)).toBe('2 d')
  })
})

describe('speechLines', () => {
  it('até 3 linhas, sem marcador de lista nem linha vazia', () => {
    const text = '1. Reusar a janela\n\n- Remover o cálculo\n2) Teste real\n4. Sobra'
    expect(speechLines(text)).toEqual(['Reusar a janela', 'Remover o cálculo', 'Teste real'])
    expect(speechLines(null)).toEqual([])
  })
})

describe('taskFlag', () => {
  it('vencida, vence hoje, senão em andamento', () => {
    const now = new Date(2026, 11, 17, 12).getTime()
    expect(taskFlag(new Date(2026, 11, 16, 12).getTime(), now)).toBe('overdue')
    expect(taskFlag(new Date(2026, 11, 17, 23).getTime(), now)).toBe('today')
    expect(taskFlag(null, now)).toBe('doing')
  })
})
