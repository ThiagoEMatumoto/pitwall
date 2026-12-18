import { describe, expect, it } from 'vitest'
import { cardTooltip, pistaTone, statusIcon, statusLabel } from './pista-status'

describe('pistaTone', () => {
  it('todo estado tem rótulo em texto, não só cor', () => {
    expect(pistaTone('waiting')).toMatchObject({
      label: 'SUA VEZ',
      textClass: 'text-flag-attention',
      barColor: 'var(--color-flag-attention)',
    })
    for (const status of ['working', 'starting'] as const) {
      expect(pistaTone(status)).toMatchObject({
        label: 'ANDANDO',
        textClass: 'text-flag-running',
        barColor: 'var(--color-flag-running)',
      })
    }
    expect(pistaTone('idle')).toMatchObject({ label: 'OCIOSO', textClass: 'text-text-dim' })
  })
})

describe('statusIcon', () => {
  it('gira só andando', () => {
    expect(statusIcon('working').spin).toBe(true)
    expect(statusIcon('starting').spin).toBe(true)
    expect(statusIcon('waiting').spin).toBe(false)
    expect(statusIcon('idle').spin).toBe(false)
  })
})

describe('cardTooltip', () => {
  it('status · tempo, e a prévia numa linha só embaixo', () => {
    expect(cardTooltip('working', 'há 2min', 'Rodando\n  os   testes')).toBe(
      'trabalhando · há 2min\nRodando os testes',
    )
  })

  it('sem prévia (ou só espaços): só a primeira linha', () => {
    expect(cardTooltip('idle', 'agora', null)).toBe('ocioso · agora')
    expect(cardTooltip('waiting', 'agora', '   \n ')).toBe('aguardando você · agora')
  })

  it('statusLabel cobre todos os estados vivos', () => {
    expect(statusLabel('starting')).toBe('iniciando')
    expect(statusLabel('ended')).toBe('encerrada')
  })
})
