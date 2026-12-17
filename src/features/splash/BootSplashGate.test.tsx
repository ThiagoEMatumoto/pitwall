import { act, createEvent, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BOOT_PREFS, type BootPrefs } from '../../../shared/boot-prefs'
import { BootSplashGate } from './BootSplashGate'

let frames: FrameRequestCallback[] = []

function nextFrame(): void {
  const due = frames
  frames = []
  act(() => due.forEach((cb) => cb(performance.now())))
}

function setup(boot: Partial<BootPrefs> = {}) {
  ;(window as unknown as { api: unknown }).api = { boot: { ...DEFAULT_BOOT_PREFS, ...boot } }
  const view = render(
    <BootSplashGate>
      <div data-testid="app">app</div>
    </BootSplashGate>,
  )
  const splash = () => view.container.querySelector<HTMLElement>('.spl')
  const app = () => view.queryByTestId('app')
  const mountApp = () => {
    nextFrame()
    nextFrame()
  }
  return { ...view, splash, app, mountApp }
}

beforeEach(() => {
  frames = []
  sessionStorage.clear()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as unknown as { api?: unknown }).api
})

describe('BootSplashGate', () => {
  it('sem intro, o app monta no 1º render', () => {
    const { splash, app } = setup({ showIntro: false })
    expect(app()).not.toBeNull()
    expect(splash()).toBeNull()
  })

  it('com intro, o app só entra depois do 1º frame da intro pintado', () => {
    const { splash, app } = setup()
    expect(splash()).not.toBeNull()
    expect(app()).toBeNull()
    nextFrame()
    expect(app()).toBeNull()
    nextFrame()
    expect(app()).not.toBeNull()
  })

  it('reload ou recuperação de crash da janela não tocam a intro de novo', () => {
    const first = setup()
    expect(first.splash()).not.toBeNull()
    first.unmount()

    const reloaded = setup()
    expect(reloaded.splash()).toBeNull()
    expect(reloaded.app()).not.toBeNull()
  })

  it('o fim da linha do tempo só tira a intro com o app já montado', () => {
    const { splash, app, mountApp, container } = setup()
    fireEvent.animationEnd(container.querySelector('.spl-clock')!)
    expect(splash()?.dataset.leaving).toBeUndefined()

    mountApp()
    expect(app()).not.toBeNull()
    expect(splash()?.dataset.leaving).toBe('true')

    // jsdom não tem TransitionEvent: o propertyName vai na mão.
    const end = createEvent.transitionEnd(splash()!)
    Object.defineProperty(end, 'propertyName', { value: 'opacity' })
    fireEvent(splash()!, end)
    expect(splash()).toBeNull()
  })

  it('qualquer tecla pula a intro sem chegar ao app', () => {
    const appKeys = vi.fn()
    window.addEventListener('keydown', appKeys)
    try {
      const { splash, mountApp } = setup()
      mountApp()
      expect(splash()?.dataset.leaving).toBeUndefined()

      fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
      expect(appKeys).not.toHaveBeenCalled()
      expect(splash()?.dataset.leaving).toBe('true')
    } finally {
      window.removeEventListener('keydown', appKeys)
    }
  })

  it('clique pula a intro', () => {
    const { splash, mountApp } = setup()
    mountApp()
    fireEvent.pointerDown(splash()!)
    expect(splash()?.dataset.leaving).toBe('true')
  })

  it('cada variante monta a sua cena', () => {
    const lights = setup({ introVariant: 'lights' })
    expect(lights.container.querySelectorAll('.spl-lamp')).toHaveLength(5)
    expect(lights.container.querySelector('.spl-streak')).toBeNull()
    lights.unmount()
    sessionStorage.clear()

    const streaks = setup({ introVariant: 'streaks' })
    expect(streaks.container.querySelectorAll('.spl-streak')).toHaveLength(8)
    expect(streaks.container.querySelector('.spl-lamp')).toBeNull()
  })

  it('GPU desligada → versão lite, sem as camadas grandes de brilho', () => {
    const { splash, container } = setup({ gpuOff: true })
    expect(splash()?.dataset.mode).toBe('lite')
    expect(container.querySelector('.spl-aura, .spl-bloom, .spl-streak, .spl-shine')).toBeNull()
    expect(container.querySelector('.spl-mark')).not.toBeNull()
  })

  it('prefers-reduced-motion → só o fade', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }))
    const { splash, container } = setup()
    expect(splash()?.dataset.mode).toBe('reduced')
    expect(container.querySelector('.spl-aura, .spl-streak')).toBeNull()
  })
})
