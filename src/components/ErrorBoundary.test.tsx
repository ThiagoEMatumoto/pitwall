import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'

function Boom(): never {
  throw new Error('quebrou no render')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  it('sem erro, renderiza só os filhos (o header não aparece)', () => {
    render(
      <ErrorBoundary header={<div data-testid="chrome" />}>
        <span>ok</span>
      </ErrorBoundary>,
    )
    expect(screen.getByText('ok')).toBeInTheDocument()
    expect(screen.queryByTestId('chrome')).not.toBeInTheDocument()
  })

  // App passa os controles da janela: sem eles, o fallback do shell fica numa
  // janela sem moldura, sem arrastar nem fechar.
  it('no erro, renderiza o header acima do fallback', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary header={<div data-testid="chrome" />}>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByTestId('chrome')).toBeInTheDocument()
    expect(screen.getByText('Algo quebrou na interface.')).toBeInTheDocument()
    expect(screen.getByText('quebrou no render')).toBeInTheDocument()
  })

  it('sem header, o fallback é o de sempre', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByText('Algo quebrou na interface.')).toBeInTheDocument()
  })

  // O Pista mora numa faixa do rodapé: o fallback padrão (tela cheia) não cabe.
  it('com fallback próprio, mostra só ele no erro', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary fallback={<div data-testid="compact" />}>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByTestId('compact')).toBeInTheDocument()
    expect(screen.queryByText('Algo quebrou na interface.')).not.toBeInTheDocument()
  })
})
