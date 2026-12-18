import { describe, expect, it } from 'vitest'
import { COMMANDS, formatCombo, matchCombo, resolveCombo } from './keybindings'

const press = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
const comboKey = (c: ReturnType<typeof resolveCombo>) =>
  JSON.stringify([!!c.mod, !!c.shift, !!c.alt, c.code ?? `Key${(c.key ?? '').toUpperCase()}`])

// Ctrl+J abre/recolhe o Pista; a equipe (Crew Dock) foi para Ctrl+Shift+J.
describe('pista.toggle', () => {
  const combo = resolveCombo('pista.toggle', {})

  it('é Ctrl+J, com rótulo próprio na lista de atalhos', () => {
    expect(matchCombo(press({ ctrlKey: true, key: 'j', code: 'KeyJ' }), combo)).toBe(true)
    expect(formatCombo(combo)).toMatch(/J$/)
    expect(COMMANDS.find((c) => c.id === 'pista.toggle')?.label).toBe(
      'Abrir/recolher o Pista, fora do terminal',
    )
  })

  it('não dispara com Shift (esse é o da equipe)', () => {
    expect(
      matchCombo(press({ ctrlKey: true, shiftKey: true, key: 'J', code: 'KeyJ' }), combo),
    ).toBe(false)
  })
})

describe('crew.focus', () => {
  const combo = resolveCombo('crew.focus', {})

  it('é Ctrl+Shift+J por code', () => {
    expect(
      matchCombo(press({ ctrlKey: true, shiftKey: true, key: 'J', code: 'KeyJ' }), combo),
    ).toBe(true)
    expect(formatCombo(combo)).toMatch(/Shift\+J$/)
  })

  it('a lista de atalhos avisa que vale só fora do terminal', () => {
    expect(COMMANDS.find((c) => c.id === 'crew.focus')?.label).toBe(
      'Focar a equipe (sessões-filhas), fora do terminal',
    )
  })

  it('Ctrl+J sozinho não é mais da equipe', () => {
    expect(matchCombo(press({ ctrlKey: true, key: 'j', code: 'KeyJ' }), combo)).toBe(false)
  })
})

describe('Ctrl+J / Ctrl+Shift+J', () => {
  it('nenhum outro atalho padrão usa os dois combos', () => {
    for (const id of ['pista.toggle', 'crew.focus']) {
      const own = comboKey(resolveCombo(id, {}))
      const others = COMMANDS.filter((c) => c.id !== id).map((c) => comboKey(c.defaultCombo))
      expect(others).not.toContain(own)
    }
  })
})
