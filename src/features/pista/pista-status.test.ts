import { describe, expect, it } from 'vitest'
import { cardSubtitle, cardTooltip, pistaTone, statusLabel } from './pista-status'

describe('pistaTone', () => {
  it('todo estado tem rótulo em texto, em sentence case; cor só em "Sua vez"', () => {
    expect(pistaTone('waiting')).toMatchObject({
      label: 'Sua vez',
      barColor: 'var(--color-flag-attention-fill)',
    })
    expect(pistaTone('waiting').textClass).toContain('text-flag-attention')
    // No Claro o rótulo vai na cor de texto; o âmbar fica na barra.
    expect(pistaTone('waiting').textClass).toContain('in-data-[scheme=light]:text-text')
    for (const status of ['working', 'starting'] as const) {
      expect(pistaTone(status)).toMatchObject({ label: 'Andando', textClass: 'text-text-dim' })
    }
    expect(pistaTone('idle')).toMatchObject({ label: 'Ocioso', textClass: 'text-text-dim' })
  })

  it('sem verde de "andando": a barra fica neutra fora de "Sua vez"', () => {
    for (const status of ['working', 'starting', 'idle', 'ended'] as const) {
      expect(pistaTone(status).barColor).not.toContain('flag-')
    }
  })
})

describe('cardSubtitle', () => {
  it('a última fala vem antes do projeto e do repo', () => {
    expect(cardSubtitle('api', ['Rodando os testes', 'Demo', 'demo-api'])).toBe('Rodando os testes')
  })

  it('pula o que repete o nome (sem diferenciar caixa nem espaços)', () => {
    expect(cardSubtitle('demo-api', [null, ' Demo-API ', 'Demo'])).toBe('Demo')
  })

  it('nada além do nome: sem 2ª linha', () => {
    expect(cardSubtitle('demo-api', [null, '', 'demo-api', undefined])).toBeNull()
  })

  it('quebras e espaços viram uma linha só', () => {
    expect(cardSubtitle('x', ['Posso   aplicar\n o plano?'])).toBe('Posso aplicar o plano?')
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
