import { afterEach, describe, expect, it, vi } from 'vitest'
import { getPreset } from '@/lib/themes'
import { applyThemePref, getCurrentThemeTokens } from './useTheme'

vi.mock('@/lib/ipc', () => ({ prefsApi: { get: vi.fn(), set: vi.fn() } }))

const root = document.documentElement

afterEach(() => {
  root.removeAttribute('style')
  root.removeAttribute('data-scheme')
})

describe('applyThemePref', () => {
  it('marks the light scheme for Claro and writes the solid accent vars', () => {
    applyThemePref({ presetId: 'paper' })
    expect(root.dataset.scheme).toBe('light')
    expect(root.style.colorScheme).toBe('light')
    expect(root.style.getPropertyValue('--color-accent-solid')).toBe('#FF5A1F')
    expect(root.style.getPropertyValue('--color-on-accent-solid')).toBe('#1A0A03')
    expect(getCurrentThemeTokens()).toEqual(getPreset('paper').tokens)
  })

  it('goes back to the dark scheme with the default theme', () => {
    applyThemePref({ presetId: 'paper' })
    applyThemePref(null)
    expect(root.dataset.scheme).toBe('dark')
    expect(root.style.colorScheme).toBe('dark')
  })

  it('keeps the light scheme under a custom accent', () => {
    applyThemePref({ presetId: 'paper', accent: '#00AAFF' })
    expect(root.dataset.scheme).toBe('light')
    expect(root.style.getPropertyValue('--color-accent-solid')).toBe('#00AAFF')
    // O bg do Claro lê mal sobre um accent claro: o texto do primário vira tinta.
    expect(root.style.getPropertyValue('--color-on-accent-solid')).toBe('#1A0A03')
  })

  it('keeps --gradient-brand defined for its remaining users', () => {
    applyThemePref(null)
    expect(root.style.getPropertyValue('--gradient-brand')).toContain('var(--color-accent)')
  })
})
