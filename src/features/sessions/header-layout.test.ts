import { describe, expect, it } from 'vitest'
import { headerLayout } from './header-layout'

describe('headerLayout', () => {
  it('960px: faixa de telemetria completa (título grande, rótulo sobre valor)', () => {
    expect(headerLayout(960)).toEqual({
      hero: true,
      telemetryInline: true,
      featureLinkIconOnly: false,
      chipsShrink: false,
      secondaryInMenu: false,
      toggleInMenu: false,
    })
  })
  it('720px: linha inteira, com modelo e tempo na linha', () => {
    expect(headerLayout(720)).toEqual({
      hero: false,
      telemetryInline: true,
      featureLinkIconOnly: false,
      chipsShrink: false,
      secondaryInMenu: false,
      toggleInMenu: false,
    })
  })
  it('480px: vínculo vira ícone, chips truncam, ações secundárias no "…"', () => {
    expect(headerLayout(480)).toEqual({
      hero: false,
      telemetryInline: false,
      featureLinkIconOnly: true,
      chipsShrink: true,
      secondaryInMenu: true,
      toggleInMenu: false,
    })
  })
  it('320px: o toggle também vai para o "…"', () => {
    expect(headerLayout(320).toggleInMenu).toBe(true)
    expect(headerLayout(320).secondaryInMenu).toBe(true)
  })
  it('sem medição: linha inteira', () => {
    expect(headerLayout(undefined).secondaryInMenu).toBe(false)
    expect(headerLayout(undefined).hero).toBe(true)
  })
})
