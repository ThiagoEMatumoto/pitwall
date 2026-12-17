import { describe, expect, it } from 'vitest'
import { DEFAULT_BOOT_PREFS, encodeBootArg, parseBootArg, type BootPrefs } from './boot-prefs'

describe('boot prefs via argv', () => {
  it('round-trips what the main encodes', () => {
    const prefs: BootPrefs = {
      showIntro: false,
      theme: { presetId: 'ember', accent: '#ff00aa' },
      gpuOff: true,
      introVariant: 'lights',
    }
    expect(parseBootArg(['electron', '--foo', encodeBootArg(prefs)])).toEqual(prefs)
  })

  it('falls back to defaults without the argument', () => {
    expect(parseBootArg(['electron', '--type=renderer'])).toEqual(DEFAULT_BOOT_PREFS)
  })

  it('falls back to defaults on a malformed argument', () => {
    expect(parseBootArg(['--pitwall-boot=%E0%A4%A'])).toEqual(DEFAULT_BOOT_PREFS)
    expect(parseBootArg(['--pitwall-boot=not-json'])).toEqual(DEFAULT_BOOT_PREFS)
    expect(parseBootArg(['--pitwall-boot=null'])).toEqual(DEFAULT_BOOT_PREFS)
  })

  it('drops fields outside the contract one by one', () => {
    const arg = `--pitwall-boot=${encodeURIComponent(
      JSON.stringify({ showIntro: 'no', theme: { accent: '#fff' }, gpuOff: 1, introVariant: 'x' }),
    )}`
    expect(parseBootArg([arg])).toEqual(DEFAULT_BOOT_PREFS)
  })

  it('keeps a theme without a custom accent', () => {
    const arg = encodeBootArg({ ...DEFAULT_BOOT_PREFS, theme: { presetId: 'ocean' } })
    expect(parseBootArg([arg]).theme).toEqual({ presetId: 'ocean' })
  })
})
