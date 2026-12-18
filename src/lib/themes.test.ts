import { describe, expect, it } from 'vitest'
import { contrastRatio } from './contrast'
import {
  DEFAULT_PRESET_ID,
  PRESETS,
  darken,
  getPreset,
  resolveTokens,
  schemeOf,
  xtermTheme,
} from './themes'

const BRAND_ORANGE = '#FF5A1F'
const BRAND_ORANGE_INK = '#1A0A03'
const CUSTOM_ACCENT = '#00AAFF'

describe('presets', () => {
  // schemeOf e a galeria identificam o preset pelo bg.
  it('ids and backgrounds are unique', () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length)
    expect(new Set(PRESETS.map((p) => p.tokens.bg)).size).toBe(PRESETS.length)
  })

  it('Claro is the only light theme', () => {
    expect(PRESETS.filter((p) => p.scheme === 'light').map((p) => [p.id, p.label])).toEqual([
      ['paper', 'Claro'],
    ])
  })

  it('each scheme agrees with how light its background is', () => {
    for (const p of PRESETS) {
      const light = contrastRatio(p.tokens.bg, '#000000') > contrastRatio(p.tokens.bg, '#FFFFFF')
      expect(light ? 'light' : 'dark', p.label).toBe(p.scheme)
    }
  })

  it('Vácuo and Claro fill the primary with the brand orange and ink text', () => {
    for (const id of [DEFAULT_PRESET_ID, 'paper']) {
      const t = getPreset(id).tokens
      expect(t['accent-solid'], id).toBe(BRAND_ORANGE)
      expect(t['on-accent-solid'], id).toBe(BRAND_ORANGE_INK)
    }
  })

  it('Vácuo uses the brand orange as text accent; Claro needs a darker one', () => {
    expect(getPreset(DEFAULT_PRESET_ID).tokens.accent).toBe(BRAND_ORANGE)
    expect(getPreset('paper').tokens.accent).not.toBe(BRAND_ORANGE)
  })

  it('Sinal, Gelo and Papaia keep their accent as the primary fill, with bg text', () => {
    for (const id of ['forest', 'ocean', 'ember']) {
      const t = getPreset(id).tokens
      expect(t['accent-solid'], id).toBe(t.accent)
      expect(t['on-accent-solid'], id).toBe(t.bg)
    }
  })
})

describe('resolveTokens', () => {
  it('falls back to Vácuo', () => {
    expect(resolveTokens(null)).toEqual(getPreset(DEFAULT_PRESET_ID).tokens)
    expect(resolveTokens({ presetId: 'nope' })).toEqual(getPreset(DEFAULT_PRESET_ID).tokens)
  })

  it('a custom accent also becomes the primary fill, with bg text', () => {
    for (const presetId of [DEFAULT_PRESET_ID, 'paper']) {
      const t = resolveTokens({ presetId, accent: CUSTOM_ACCENT })
      expect(t.accent).toBe(CUSTOM_ACCENT)
      expect(t['accent-dim']).toBe(darken(CUSTOM_ACCENT))
      expect(t['accent-solid']).toBe(CUSTOM_ACCENT)
      expect(t['on-accent-solid']).toBe(getPreset(presetId).tokens.bg)
    }
  })
})

describe('schemeOf', () => {
  it('returns the preset scheme, also under a custom accent', () => {
    for (const p of PRESETS) {
      expect(schemeOf(p.tokens), p.label).toBe(p.scheme)
      expect(schemeOf(resolveTokens({ presetId: p.id, accent: CUSTOM_ACCENT })), p.label).toBe(
        p.scheme,
      )
    }
  })
})

describe('xtermTheme', () => {
  const ANSI_KEYS = [
    'black',
    'red',
    'green',
    'yellow',
    'blue',
    'magenta',
    'cyan',
    'white',
    'brightBlack',
    'brightRed',
    'brightGreen',
    'brightYellow',
    'brightBlue',
    'brightMagenta',
    'brightCyan',
    'brightWhite',
  ] as const

  it('dark themes override only black/brightBlack and keep the xterm ANSI defaults', () => {
    const t = getPreset(DEFAULT_PRESET_ID).tokens
    const x = xtermTheme(t)
    expect(x.background).toBe(t.bg)
    expect(x.black).toBe(t.surface)
    expect(x.brightBlack).toBe(t['text-dim'])
    expect(x.white).toBeUndefined()
    expect(x.brightWhite).toBeUndefined()
  })

  it('Claro gets a full ANSI palette readable on its background (>= 3:1)', () => {
    const t = getPreset('paper').tokens
    const x = xtermTheme(t)
    expect(x.background).toBe(t.bg)
    expect(x.foreground).toBe(t.text)
    for (const key of ANSI_KEYS) {
      const color = x[key]
      expect(color, key).toBeDefined()
      expect(contrastRatio(color as string, t.bg), key).toBeGreaterThanOrEqual(3)
    }
  })
})
