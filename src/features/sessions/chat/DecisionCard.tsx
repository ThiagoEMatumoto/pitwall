import { forwardRef, type ReactNode } from 'react'
import { Surface, type SurfaceProps } from '@/components/ui/primitives'

// Cor só na borda: tingir o fundo deixava o card oliva no Claro (ver YourTurnCard).
// Vai em style porque material-elevated define o atalho `border`, e a ordem entre
// utilitários não garante que um border-flag-attention venceria.
const ATTENTION_BORDER = { borderColor: 'var(--color-flag-attention-fill)' } as const

// O Button primitivo não encolhe nem quebra linha (pw-btn-intrinsic); num pane
// estreito as ações passavam da borda do card. Aqui elas ficam limitadas à largura
// do card e o rótulo quebra linha, como fazia o botão legado.
export const DECISION_ACTIONS_FIT =
  '[&_.pw-btn]:max-w-full [&_.pw-btn]:whitespace-normal @max-xs/decision:[&_.pw-btn]:px-g2'

// Fileira de ações de um card de decisão: em linha, quebrando quando falta
// espaço. Num card estreito (menos de 20rem) vira coluna de botões de largura
// cheia, e as dicas de teclado (DECISION_KBD) somem: lá elas só empurravam o
// rótulo para fora.
// Uma fileira só quando os três botões cabem (24rem); abaixo disso, uma pilha de
// largura cheia, como num alerta. A 20rem a fileira quebrava e deixava o último
// botão sozinho na segunda linha. No card estreito o botão perde padding para a
// palavra caber inteira.
export function DecisionActions({ children }: { children: ReactNode }) {
  return (
    <div className="@container/actions">
      <div className="flex flex-col items-stretch gap-g2 @sm/actions:flex-row @sm/actions:flex-wrap @sm/actions:items-center">
        {children}
      </div>
    </div>
  )
}

export const DECISION_KBD = 'hidden @xs/actions:inline-flex'

interface DecisionCardProps extends Omit<SurfaceProps, 'material' | 'elevation'> {
  // Esperando o humano: elevação 2 e a borda de "sua vez". Decidido: elevação 1.
  pending: boolean
}

// Num pane estreito o card não cresce além da coluna (min-w-0/max-w-full). A prosa
// quebra por palavra e hifeniza (lang pt-BR); só código e URL quebram em qualquer
// ponto (chat.css): um token como calcularJuros(fatura) empurrava o card para fora
// do pane, e anywhere na prosa partia "Pergunta" em "Pergu nta". É container para o
// padding encolher de g4 para g3 abaixo de 20rem.
const DECISION_FRAME = '@container/decision min-w-0 max-w-full [overflow-wrap:break-word] hyphens-auto'

// Moldura comum dos cards em que o humano decide algo no chat (plano, permissão,
// pergunta). Um só sinal de "sua vez" — a borda —, sem pulso nem gradiente.
export const DecisionCard = forwardRef<HTMLDivElement, DecisionCardProps>(function DecisionCard(
  { pending, radius = 'panel', className, style, ...rest },
  ref,
) {
  return (
    <Surface
      ref={ref}
      material="elevated"
      elevation={pending ? 2 : 1}
      radius={radius}
      data-pending={pending || undefined}
      data-decision-card=""
      className={[DECISION_FRAME, DECISION_ACTIONS_FIT, className].filter(Boolean).join(' ')}
      style={pending ? { ...style, ...ATTENTION_BORDER } : style}
      {...rest}
    />
  )
})
