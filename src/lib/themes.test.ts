import { describe, expect, it } from 'vitest'
import { contrastRatio } from './contrast'
import {
  DEFAULT_PRESET_ID,
  PRESETS,
  darken,
  getPreset,
  resolveTokens,
  schemeOf,
  xtermMinimumContrast,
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

  // Escuros: a bandeira amarela já é marca e texto, com bg por cima (como os
  // badges faziam antes do par existir), então nada muda neles.
  it('dark themes: the attention fill is the attention flag, with bg ink', () => {
    for (const p of PRESETS.filter((x) => x.scheme === 'dark')) {
      expect(p.tokens['flag-attention-fill'], p.label).toBe(p.tokens['flag-attention'])
      expect(p.tokens['on-flag-attention'], p.label).toBe(p.tokens.bg)
    }
  })

  // Claro: o texto de atenção (AA) é escuro demais para marca; a marca/preenchimento
  // é um âmbar mais claro, e o que vai por cima dele é a tinta escura.
  it('Claro: the attention fill is a lighter amber than the attention text, with dark ink', () => {
    const t = getPreset('paper').tokens
    expect(t['flag-attention']).toBe('#725D00')
    expect(t['flag-attention-fill']).toBe('#B67C00')
    expect(contrastRatio(t['flag-attention-fill'], '#FFFFFF')).toBeLessThan(
      contrastRatio(t['flag-attention'], '#FFFFFF'),
    )
    expect(t['on-flag-attention']).toBe(t.text)
  })
})

describe('resolveTokens', () => {
  it('falls back to Vácuo', () => {
    expect(resolveTokens(null)).toEqual(getPreset(DEFAULT_PRESET_ID).tokens)
    expect(resolveTokens({ presetId: 'nope' })).toEqual(getPreset(DEFAULT_PRESET_ID).tokens)
  })

  it('a custom accent always becomes the primary fill', () => {
    for (const p of PRESETS) {
      expect(
        resolveTokens({ presetId: p.id, accent: CUSTOM_ACCENT })['accent-solid'],
        p.label,
      ).toBe(CUSTOM_ACCENT)
    }
  })

  it('Vácuo + a light custom accent keeps it as text, dim and fill, with bg text', () => {
    const accent = '#9D8CFF'
    const t = resolveTokens({ presetId: DEFAULT_PRESET_ID, accent })
    expect(t.accent).toBe(accent)
    expect(t['accent-dim']).toBe(darken(accent))
    expect(t['accent-solid']).toBe(accent)
    expect(t['on-accent-solid']).toBe(getPreset(DEFAULT_PRESET_ID).tokens.bg)
  })

  // O bg do Claro sobre um accent claro dava ~2,4:1, e o próprio accent como
  // texto sobre as superfícies claras também ficava abaixo de AA.
  it('Claro + a light custom accent: ink on the fill and a darker text accent, both AA', () => {
    const accent = '#9D8CFF'
    const t = resolveTokens({ presetId: 'paper', accent })
    expect(t['accent-solid']).toBe(accent)
    expect(t['on-accent-solid']).toBe(BRAND_ORANGE_INK)
    expect(contrastRatio(t['on-accent-solid'], t['accent-solid'])).toBeGreaterThanOrEqual(4.5)
    expect(t.accent).not.toBe(accent)
    for (const surface of [t.bg, t.surface, t['surface-2']]) {
      expect(contrastRatio(t.accent, surface), surface).toBeGreaterThanOrEqual(4.5)
    }
    expect(t['accent-dim']).toBe(darken(t.accent))
  })

  // Accent escuro num tema escuro: tinta e bg são escuros, só o text claro lê.
  it('Vácuo + a dark custom accent puts the light text on the fill, AA', () => {
    const accent = '#3A2BAA'
    const t = resolveTokens({ presetId: DEFAULT_PRESET_ID, accent })
    expect(t['on-accent-solid']).toBe(getPreset(DEFAULT_PRESET_ID).tokens.text)
    expect(contrastRatio(t['on-accent-solid'], t['accent-solid'])).toBeGreaterThanOrEqual(4.5)
  })

  it('a custom accent leaves the attention text, fill and ink of the preset alone', () => {
    for (const p of PRESETS) {
      const t = resolveTokens({ presetId: p.id, accent: CUSTOM_ACCENT })
      for (const key of ['flag-attention', 'flag-attention-fill', 'on-flag-attention'] as const) {
        expect(t[key], `${p.label} ${key}`).toBe(p.tokens[key])
      }
    }
  })

  it('the text accent passes AA on every preset surface, whatever the custom color', () => {
    for (const p of PRESETS) {
      for (const accent of [CUSTOM_ACCENT, '#9D8CFF', '#FFE066', '#3A2BAA']) {
        const t = resolveTokens({ presetId: p.id, accent })
        for (const surface of [t.bg, t.surface, t['surface-2']]) {
          expect(contrastRatio(t.accent, surface), `${p.label} ${accent}`).toBeGreaterThanOrEqual(
            4.5,
          )
        }
      }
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

  // Com o border (#DAD9D4) a seleção dava 1,29:1 sobre o bg e quase não aparecia.
  it('Claro selection shows on the bg (>= 1.5:1) and keeps text readable (>= 7:1)', () => {
    const t = getPreset('paper').tokens
    const x = xtermTheme(t)
    expect(contrastRatio(x.selectionBackground, x.background)).toBeGreaterThanOrEqual(1.5)
    expect(contrastRatio(x.foreground, x.selectionBackground)).toBeGreaterThanOrEqual(7)
  })

  it('dark themes keep the border as selection', () => {
    expect(xtermTheme(getPreset(DEFAULT_PRESET_ID).tokens).selectionBackground).toBe('#26252E')
    for (const p of PRESETS.filter((preset) => preset.scheme === 'dark')) {
      expect(xtermTheme(p.tokens).selectionBackground, p.label).toBe(p.tokens.border)
    }
  })
})

describe('xtermMinimumContrast', () => {
  // As TUIs pintam com cores de 256 (o Claude Code: 153, 216, 174…) pensadas para
  // fundo escuro; elas não passam pela paleta ANSI. No Claro, o xterm ajusta o
  // texto até 4.5:1 contra o fundo da célula (seleção incluída).
  it('Claro garante AA (4.5:1) para qualquer cor de texto', () => {
    expect(xtermMinimumContrast(getPreset('paper').tokens)).toBe(4.5)
  })

  it('temas escuros não mexem nas cores (1 = desligado)', () => {
    for (const p of PRESETS.filter((preset) => preset.scheme === 'dark')) {
      expect(xtermMinimumContrast(p.tokens), p.label).toBe(1)
    }
  })
})
