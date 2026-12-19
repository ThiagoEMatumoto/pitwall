import { act, createEvent, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BOOT_PREFS, type BootPrefs } from '../../../shared/boot-prefs'
import { markBootSettled } from './boot-sequence'
import { BootSplashGate } from './BootSplashGate'
import { createIntroSound } from './intro-sound'

vi.mock('./boot-sequence', () => ({ markBootSettled: vi.fn() }))
vi.mock('./intro-sound', () => ({ createIntroSound: vi.fn() }))

const sound = { play: vi.fn(() => 'played' as const), fadeOut: vi.fn(), dispose: vi.fn() }

// jsdom não tem AnimationEvent: o animationName vai na mão.
function animStart(el: Element, animationName: string) {
  const ev = createEvent.animationStart(el)
  Object.defineProperty(ev, 'animationName', { value: animationName })
  fireEvent(el, ev)
}

let frames: FrameRequestCallback[] = []

let frameTime = 0
function nextFrame(): void {
  frameTime += 16
  const due = frames
  frames = []
  act(() => due.forEach((cb) => cb(frameTime)))
}

function setup(boot: Partial<BootPrefs> = {}) {
  ;(window as unknown as { api: unknown }).api = { boot: { ...DEFAULT_BOOT_PREFS, ...boot } }
  const view = render(
    <BootSplashGate>
      <div data-testid="app">app</div>
    </BootSplashGate>,
  )
  // A cena entra quando a janela apresenta quadros no ritmo por 80 ms.
  for (let i = 0; i < 6; i++) nextFrame()
  const splash = () => view.container.querySelector<HTMLElement>('.spl')
  const app = () => view.queryByTestId('app')
  const endIntro = () => fireEvent.animationEnd(view.container.querySelector('.spl-clock')!)
  // A saída espera o app recém-montado assentar: 3 intervalos de quadro curtos.
  const paintApp = () => {
    for (let i = 0; i < 4; i++) nextFrame()
  }
  return { ...view, splash, app, endIntro, paintApp }
}

beforeEach(() => {
  vi.mocked(markBootSettled).mockClear()
  vi.mocked(createIntroSound).mockReset().mockReturnValue(sound)
  Object.values(sound).forEach((fn) => fn.mockClear())
  frames = []
  frameTime = 0
  sessionStorage.clear()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as unknown as { api?: unknown }).api
})

describe('BootSplashGate', () => {
  it('sem intro, o app monta no 1º render e o restore já pode seguir', () => {
    const { splash, app } = setup({ showIntro: false })
    expect(app()).not.toBeNull()
    expect(splash()).toBeNull()
    expect(markBootSettled).toHaveBeenCalledTimes(1)
  })

  it('com intro, o app só monta quando a intro termina', () => {
    const { splash, app, endIntro } = setup()
    expect(splash()).not.toBeNull()
    expect(app()).toBeNull()
    endIntro()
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

  it('a saída só começa com o app montado e pintado, e o transitionend desmonta', () => {
    const { splash, endIntro, paintApp } = setup()
    endIntro()
    expect(splash()?.dataset.leaving).toBeUndefined()

    paintApp()
    expect(splash()?.dataset.leaving).toBe('true')

    // jsdom não tem TransitionEvent: o propertyName vai na mão.
    const end = createEvent.transitionEnd(splash()!)
    Object.defineProperty(end, 'propertyName', { value: 'opacity' })
    expect(markBootSettled).not.toHaveBeenCalled()
    fireEvent(splash()!, end)
    expect(splash()).toBeNull()
    expect(markBootSettled).toHaveBeenCalledTimes(1)
  })

  it('prepara a cena antes de iniciar o relógio com quadros estáveis', () => {
    ;(window as unknown as { api: unknown }).api = { boot: DEFAULT_BOOT_PREFS }
    const { container } = render(
      <BootSplashGate>
        <div />
      </BootSplashGate>,
    )
    expect(container.querySelector('.spl')).not.toBeNull()
    expect(container.querySelector('.spl[data-preparing] .spl-stage')).not.toBeNull()
    expect(container.querySelector('.spl-clock')).toBeNull()
    for (let i = 0; i < 4; i++) nextFrame()
    expect(container.querySelector('.spl[data-preparing] .spl-stage')).not.toBeNull()
    expect(container.querySelector('.spl-clock')).toBeNull()
    nextFrame()
    nextFrame()
    expect(container.querySelector('.spl[data-preparing]')).toBeNull()
    expect(container.querySelector('.spl-clock')).not.toBeNull()
  })

  it('janela sem quadros: a saída não fica presa esperando o app pintar', () => {
    vi.useFakeTimers()
    try {
      const { splash, endIntro } = setup()
      endIntro()
      expect(splash()?.dataset.leaving).toBeUndefined()
      act(() => vi.advanceTimersByTime(700))
      expect(splash()?.dataset.leaving).toBe('true')
    } finally {
      vi.useRealTimers()
    }
  })

  it('pular durante o preparo cancela a largada e não cria outro relógio', () => {
    ;(window as unknown as { api: unknown }).api = { boot: DEFAULT_BOOT_PREFS }
    const view = render(<BootSplashGate><div data-testid="app" /></BootSplashGate>)
    expect(view.container.querySelector('.spl[data-preparing]')).not.toBeNull()
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(view.queryByTestId('app')).not.toBeNull()
    for (let i = 0; i < 8; i++) nextFrame()
    expect(view.container.querySelector('.spl-clock')).toBeNull()
    expect(view.container.querySelector('.spl[data-leaving]')).not.toBeNull()
  })

  it('qualquer tecla pula a intro sem chegar ao app', () => {
    const appKeys = vi.fn()
    window.addEventListener('keydown', appKeys)
    try {
      const { splash, app, paintApp } = setup()
      fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
      expect(appKeys).not.toHaveBeenCalled()
      expect(app()).not.toBeNull()
      paintApp()
      expect(splash()?.dataset.leaving).toBe('true')
    } finally {
      window.removeEventListener('keydown', appKeys)
    }
  })

  it('tecla segurada: o auto-repeat não vaza para o app durante a saída', () => {
    const appKeys = vi.fn()
    window.addEventListener('keydown', appKeys)
    try {
      const { splash, paintApp } = setup()
      fireEvent.keyDown(document.body, { key: 'Enter' })
      paintApp()
      expect(splash()?.dataset.leaving).toBe('true')
      fireEvent.keyDown(document.body, { key: 'Enter', repeat: true })
      expect(appKeys).not.toHaveBeenCalled()
      fireEvent.keyDown(document.body, { key: 'a' })
      expect(appKeys).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', appKeys)
    }
  })

  it('clique pula a intro', () => {
    const { splash, app, paintApp } = setup()
    fireEvent.pointerDown(splash()!)
    expect(app()).not.toBeNull()
    paintApp()
    expect(splash()?.dataset.leaving).toBe('true')
  })

  it('a cena tem as faixas que convergem, as que cruzam a tela e o clarão', () => {
    const { container } = setup()
    expect(container.querySelectorAll('.spl-streak')).toHaveLength(8)
    expect(container.querySelectorAll('.spl-flyby')).toHaveLength(4)
    expect(container.querySelector('.spl-camera .spl-flash')).not.toBeNull()
  })

  it('GPU desligada → versão lite, sem as camadas grandes de brilho', () => {
    const { splash, container } = setup({ gpuOff: true })
    expect(splash()?.dataset.mode).toBe('lite')
    expect(
      container.querySelector('.spl-aura, .spl-flash, .spl-bloom, .spl-trail, .spl-shine'),
    ).toBeNull()
    expect(container.querySelector('.spl-mark')).not.toBeNull()
  })

  it('prefers-reduced-motion → só o fade', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }))
    const { splash, container } = setup()
    expect(splash()?.dataset.mode).toBe('reduced')
    expect(container.querySelector('.spl-aura, .spl-trail, .spl-flash')).toBeNull()
  })
})

describe('som da intro', () => {
  it('desligado por padrão: nem abre o dispositivo de áudio', () => {
    const { container } = setup()
    animStart(container.querySelector('.spl-flash')!, 'spl-flash')
    expect(createIntroSound).not.toHaveBeenCalled()
  })

  it('intro desligada: nada toca, mesmo com o som ligado', () => {
    const { app } = setup({ showIntro: false, introSound: true })
    expect(app()).not.toBeNull()
    expect(createIntroSound).not.toHaveBeenCalled()
  })

  it('ligado: o contexto nasce antes da cena e o som larga no clarão', () => {
    const { container } = setup({ introSound: true })
    expect(createIntroSound).toHaveBeenCalledTimes(1)
    expect(sound.play).not.toHaveBeenCalled()
    animStart(container.querySelector('.spl-flash')!, 'spl-flash')
    expect(sound.play).toHaveBeenCalledTimes(1)
  })

  it('GPU desligada: larga na entrada do logo', () => {
    const { container } = setup({ introSound: true, gpuOff: true })
    animStart(container.querySelector('.spl-lockup')!, 'spl-fade-in')
    expect(sound.play).toHaveBeenCalledTimes(1)
  })

  it('outras animações não dão a largada', () => {
    const { container } = setup({ introSound: true })
    animStart(container.querySelector('.spl-streak')!, 'spl-streak')
    expect(sound.play).not.toHaveBeenCalled()
  })

  it('pular antes da largada: o animationstart do finish() não toca, e o som abaixa logo', () => {
    const { container, splash, paintApp } = setup({ introSound: true })
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(sound.fadeOut).toHaveBeenCalledWith(150)
    animStart(container.querySelector('.spl-flash')!, 'spl-flash')
    expect(sound.play).not.toHaveBeenCalled()
    paintApp()
    const ev = createEvent.transitionEnd(splash()!)
    Object.defineProperty(ev, 'propertyName', { value: 'opacity' })
    fireEvent(splash()!, ev)
    expect(sound.dispose).toHaveBeenCalledTimes(1)
  })

  it('fim natural: o som acompanha o fade da tela e o contexto fecha quando a intro sai', () => {
    const { container, splash, endIntro, paintApp } = setup({ introSound: true })
    animStart(container.querySelector('.spl-flash')!, 'spl-flash')
    endIntro()
    paintApp()
    expect(splash()?.dataset.leaving).toBe('true')
    expect(sound.fadeOut).toHaveBeenCalledWith(200)
    expect(sound.dispose).not.toHaveBeenCalled()
    const ev = createEvent.transitionEnd(splash()!)
    Object.defineProperty(ev, 'propertyName', { value: 'opacity' })
    fireEvent(splash()!, ev)
    expect(splash()).toBeNull()
    expect(sound.dispose).toHaveBeenCalledTimes(1)
  })
})
