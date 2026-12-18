import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleDockKeys, isTerminalTarget } from './dock-keys'

const CTRL_J: KeyboardEventInit = { ctrlKey: true, key: 'j', code: 'KeyJ' }
const CTRL_SHIFT_J: KeyboardEventInit = { ctrlKey: true, shiftKey: true, key: 'J', code: 'KeyJ' }

// O xterm de verdade: um .xterm com o textarea auxiliar que recebe as teclas.
function xtermTextarea(): HTMLTextAreaElement {
  const root = document.createElement('div')
  root.className = 'xterm'
  const textarea = document.createElement('textarea')
  textarea.className = 'xterm-helper-textarea'
  root.appendChild(textarea)
  document.body.appendChild(root)
  return textarea
}

// Fora do terminal: um campo de texto do app, como o Composer.
function appTextarea(): HTMLTextAreaElement {
  const textarea = document.createElement('textarea')
  document.body.appendChild(textarea)
  return textarea
}

// Como no AppShell: listener global na janela, em captura. `reached` diz se a
// tecla ainda chegou ao alvo (o xterm escuta no próprio textarea).
function press(target: HTMLElement, init: KeyboardEventInit, { crew = true } = {}) {
  const actions = { togglePista: vi.fn(), focusCrew: crew ? vi.fn() : undefined }
  const handled: boolean[] = []
  const onKey = (e: KeyboardEvent) => handled.push(handleDockKeys(e, {}, actions))
  let reached = false
  const onTarget = () => {
    reached = true
  }
  window.addEventListener('keydown', onKey, true)
  target.addEventListener('keydown', onTarget)
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  window.removeEventListener('keydown', onKey, true)
  target.removeEventListener('keydown', onTarget)
  return { handled: handled[0], prevented: event.defaultPrevented, reached, actions }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('isTerminalTarget', () => {
  it('o textarea auxiliar do xterm e qualquer nó dentro do .xterm são do terminal', () => {
    const textarea = xtermTextarea()
    const row = document.createElement('span')
    textarea.parentElement!.appendChild(row)
    expect(isTerminalTarget(textarea)).toBe(true)
    expect(isTerminalTarget(row)).toBe(true)
  })

  it('campo do app, body e alvo nulo não são', () => {
    expect(isTerminalTarget(appTextarea())).toBe(false)
    expect(isTerminalTarget(document.body)).toBe(false)
    expect(isTerminalTarget(null)).toBe(false)
  })
})

describe('Ctrl+J (Pista)', () => {
  it('fora do terminal: alterna o Pista e engole a tecla', () => {
    const r = press(appTextarea(), CTRL_J)
    expect(r.actions.togglePista).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ handled: true, prevented: true, reached: false })
  })

  it('no xterm: não dispara, sem preventDefault, e o ^J chega ao terminal', () => {
    const r = press(xtermTextarea(), CTRL_J)
    expect(r.actions.togglePista).not.toHaveBeenCalled()
    expect(r.actions.focusCrew).not.toHaveBeenCalled()
    expect(r).toMatchObject({ handled: false, prevented: false, reached: true })
  })
})

describe('Ctrl+Shift+J (equipe)', () => {
  it('fora do terminal: foca a equipe e engole a tecla', () => {
    const r = press(appTextarea(), CTRL_SHIFT_J)
    expect(r.actions.focusCrew).toHaveBeenCalledTimes(1)
    expect(r.actions.togglePista).not.toHaveBeenCalled()
    expect(r).toMatchObject({ handled: true, prevented: true, reached: false })
  })

  it('no xterm: não dispara, sem preventDefault, e a tecla chega ao terminal', () => {
    const r = press(xtermTextarea(), CTRL_SHIFT_J)
    expect(r.actions.focusCrew).not.toHaveBeenCalled()
    expect(r.actions.togglePista).not.toHaveBeenCalled()
    expect(r).toMatchObject({ handled: false, prevented: false, reached: true })
  })

  it('sem equipe: não engole a tecla, mas o handler global para ali', () => {
    const r = press(appTextarea(), CTRL_SHIFT_J, { crew: false })
    expect(r).toMatchObject({ handled: true, prevented: false, reached: true })
  })
})

it('outras teclas passam intocadas', () => {
  const r = press(appTextarea(), { ctrlKey: true, key: 'k', code: 'KeyK' })
  expect(r).toMatchObject({ handled: false, prevented: false, reached: true })
})

// Se o AppShell voltar a casar as duas teclas por conta própria, o xterm perde o
// ^J de novo sem que os testes acima percebam.
describe('AppShell', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/app/AppShell.tsx'), 'utf8')

  it('trata Ctrl+J e Ctrl+Shift+J só pelo handleDockKeys', () => {
    expect(source).toContain('handleDockKeys(e, overrides, ')
    expect(source).not.toMatch(/resolveCombo\('(pista\.toggle|crew\.focus)'/)
  })
})
