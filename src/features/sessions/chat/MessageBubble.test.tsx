import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

// O MarkdownViewer importa o preload; aqui ele é inerte.
vi.mock('@/lib/ipc', () => {
  const inert = new Proxy({}, { get: () => () => Promise.resolve(null) })
  return new Proxy({}, { get: () => inert })
})
import { MessageBubble } from './MessageBubble'

// Classes fora dos tokens (tamanho/raio/entrelinha arbitrários) não podem voltar.
const ARBITRARY = /(?:^|\s)(?:text-\[\d|rounded-\[|leading-\[)/

describe('MessageBubble', () => {
  it('agente: prosa em text-body, na medida de leitura, sem moldura', () => {
    const { container } = render(<MessageBubble role="assistant" text="Olá **mundo**" />)
    const prose = container.querySelector('.chat-prose')
    expect(prose).not.toBeNull()
    expect(prose).toHaveClass('text-body')
    expect(prose!.className).not.toMatch(ARBITRARY)
    expect(screen.getByText('mundo').tagName).toBe('STRONG')
  })

  it('agente interrompido fecha com o rodapé explícito', () => {
    render(<MessageBubble role="assistant" text="meia resposta" interrupted />)
    expect(screen.getByText(/Interrompido — a resposta parou aqui/)).toBeInTheDocument()
  })

  it('usuário: balão com raio de token e cauda inferior-direita, mesmo corpo da prosa', () => {
    render(<MessageBubble role="user" text="faz isso" />)
    const bubble = screen.getByText('faz isso').closest('.rounded-panel')
    expect(bubble).not.toBeNull()
    expect(bubble).toHaveClass('rounded-br-control', 'text-body')
    expect(bubble!.className).not.toMatch(ARBITRARY)
  })

  it('usuário pendente mostra "enviando…" esmaecido e esconde o rewind', () => {
    render(<MessageBubble role="user" text="oi" pending onRewind={() => {}} />)
    expect(screen.getByText('enviando…')).toBeInTheDocument()
    expect(screen.getByText('oi').closest('.rounded-panel')).toHaveClass('opacity-60')
    expect(screen.queryByTestId('rewind-here')).toBeNull()
  })

  it('rewind: chama o handler; desabilitado explica o porquê no title', () => {
    const onRewind = vi.fn()
    const { rerender } = render(<MessageBubble role="user" text="oi" onRewind={onRewind} />)
    fireEvent.click(screen.getByTestId('rewind-here'))
    expect(onRewind).toHaveBeenCalledOnce()

    rerender(
      <MessageBubble role="user" text="oi" onRewind={onRewind} rewindDisabled="Sessão ocupada" />,
    )
    const btn = screen.getByTestId('rewind-here')
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('title', 'Sessão ocupada')
  })
})
