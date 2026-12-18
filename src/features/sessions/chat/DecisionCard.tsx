import { forwardRef } from 'react'
import { Surface, type SurfaceProps } from '@/components/ui/primitives'

// Cor só na borda: tingir o fundo deixava o card oliva no Claro (ver YourTurnCard).
// Vai em style porque material-elevated define o atalho `border`, e a ordem entre
// utilitários não garante que um border-flag-attention venceria.
const ATTENTION_BORDER = { borderColor: 'var(--color-flag-attention)' } as const

interface DecisionCardProps extends Omit<SurfaceProps, 'material' | 'elevation'> {
  // Esperando o humano: elevação 2 e a borda de "sua vez". Decidido: elevação 1.
  pending: boolean
}

// Moldura comum dos cards em que o humano decide algo no chat (plano, permissão,
// pergunta). Um só sinal de "sua vez" — a borda —, sem pulso nem gradiente.
export const DecisionCard = forwardRef<HTMLDivElement, DecisionCardProps>(function DecisionCard(
  { pending, radius = 'panel', style, ...rest },
  ref,
) {
  return (
    <Surface
      ref={ref}
      material="elevated"
      elevation={pending ? 2 : 1}
      radius={radius}
      data-pending={pending || undefined}
      style={pending ? { ...style, ...ATTENTION_BORDER } : style}
      {...rest}
    />
  )
})
