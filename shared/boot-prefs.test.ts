import { describe, expect, it } from 'vitest'
import { DEFAULT_BOOT_PREFS, encodeBootArg, parseBootArg, type BootPrefs } from './boot-prefs'

describe('boot prefs via argv', () => {
  it('round-trips what the main encodes', () => {
    const prefs: BootPrefs = {
      showIntro: false,
      introSound: true,
      theme: { presetId: 'ember', accent: '#ff00aa' },
      gpuOff: true,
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
      JSON.stringify({
        showIntro: 'no',
        introSound: 'yes',
        theme: { accent: '#fff' },
        gpuOff: 1,
      }),
    )}`
    expect(parseBootArg([arg])).toEqual(DEFAULT_BOOT_PREFS)
  })

  it('keeps the intro sound off unless the main says true', () => {
    expect(DEFAULT_BOOT_PREFS.introSound).toBe(false)
    const legacy = `--pitwall-boot=${encodeURIComponent(JSON.stringify({ showIntro: true }))}`
    expect(parseBootArg([legacy]).introSound).toBe(false)
  })

  it('keeps a theme without a custom accent', () => {
    const arg = encodeBootArg({ ...DEFAULT_BOOT_PREFS, theme: { presetId: 'ocean' } })
    expect(parseBootArg([arg]).theme).toEqual({ presetId: 'ocean' })
  })
})
