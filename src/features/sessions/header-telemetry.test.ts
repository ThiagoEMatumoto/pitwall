import { describe, expect, it } from 'vitest'
import { modelDisplayName } from './header-telemetry'

describe('modelDisplayName', () => {
  it('nome da família com a versão em ponto', () => {
    expect(modelDisplayName('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelDisplayName('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
    expect(modelDisplayName('claude-sonnet-5-5[1m]')).toBe('Sonnet 5.5')
  })

  it('versão de um número só', () => {
    expect(modelDisplayName('claude-fable-5')).toBe('Fable 5')
  })

  it('id antigo, com a versão antes da família', () => {
    expect(modelDisplayName('claude-3-5-sonnet-20241022')).toBe('Sonnet 3.5')
    expect(modelDisplayName('claude-3-opus-20240229')).toBe('Opus 3')
  })

  it('id desconhecido perde o prefixo e a data, sem inventar nome', () => {
    expect(modelDisplayName('claude-nova-1-20260101')).toBe('nova-1')
    expect(modelDisplayName('gpt-5.2-codex')).toBe('gpt-5.2-codex')
  })
})
