import { beforeEach, describe, expect, it, vi } from 'vitest'

const prefs = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))

vi.mock('@/lib/ipc', () => ({ prefsApi: prefs }))

import { dropStaleCrewFocusOverride, useKeybindingsStore } from './keybindings-store'

const CTRL_J = { mod: true, code: 'KeyJ' }
const CTRL_SHIFT_J = { mod: true, shift: true, code: 'KeyJ' }
const PALETTE = { mod: true, key: 'p' }

beforeEach(() => {
  prefs.get.mockReset()
  prefs.set.mockReset()
  // load() só roda uma vez por guarda `loaded`.
  useKeybindingsStore.setState({ overrides: {}, loaded: false })
})

describe('dropStaleCrewFocusOverride', () => {
  it('descarta crew.focus em Ctrl+J, por code ou por key', () => {
    expect(dropStaleCrewFocusOverride({ 'crew.focus': CTRL_J })).toEqual({})
    expect(dropStaleCrewFocusOverride({ 'crew.focus': { mod: true, key: 'j' } })).toEqual({})
  })

  it('devolve o mesmo objeto quando não há nada a limpar', () => {
    const overrides = { 'crew.focus': CTRL_SHIFT_J, 'palette.toggle': PALETTE }
    expect(dropStaleCrewFocusOverride(overrides)).toBe(overrides)
  })
})

describe('useKeybindingsStore.load', () => {
  it('remove o override crew.focus em Ctrl+J e persiste sem ele', async () => {
    prefs.get.mockResolvedValue({ 'crew.focus': CTRL_J, 'palette.toggle': PALETTE })

    await useKeybindingsStore.getState().load()

    expect(useKeybindingsStore.getState().overrides).toEqual({ 'palette.toggle': PALETTE })
    expect(prefs.set).toHaveBeenCalledTimes(1)
    expect(prefs.set).toHaveBeenCalledWith('keybindings', { 'palette.toggle': PALETTE })
  })

  it('mantém crew.focus em Ctrl+Shift+J e não regrava as prefs', async () => {
    prefs.get.mockResolvedValue({ 'crew.focus': CTRL_SHIFT_J })

    await useKeybindingsStore.getState().load()

    expect(useKeybindingsStore.getState().overrides).toEqual({ 'crew.focus': CTRL_SHIFT_J })
    expect(prefs.set).not.toHaveBeenCalled()
  })

  it('mantém crew.focus em outro atalho e não regrava as prefs', async () => {
    const altJ = { alt: true, code: 'KeyJ' }
    prefs.get.mockResolvedValue({ 'crew.focus': altJ })

    await useKeybindingsStore.getState().load()

    expect(useKeybindingsStore.getState().overrides).toEqual({ 'crew.focus': altJ })
    expect(prefs.set).not.toHaveBeenCalled()
  })

  it('preserva overrides de outros comandos, inclusive o pista.toggle em Ctrl+J', async () => {
    const stored = { 'pista.toggle': CTRL_J, 'palette.toggle': PALETTE }
    prefs.get.mockResolvedValue(stored)

    await useKeybindingsStore.getState().load()

    expect(useKeybindingsStore.getState().overrides).toEqual(stored)
    expect(prefs.set).not.toHaveBeenCalled()
  })

  it('sem prefs salvas, fica vazio e não grava nada', async () => {
    prefs.get.mockResolvedValue(null)

    await useKeybindingsStore.getState().load()

    expect(useKeybindingsStore.getState().overrides).toEqual({})
    expect(useKeybindingsStore.getState().loaded).toBe(true)
    expect(prefs.set).not.toHaveBeenCalled()
  })
})
