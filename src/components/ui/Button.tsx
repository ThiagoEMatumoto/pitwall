import type { ButtonHTMLAttributes } from 'react'
import { cx } from '@/features/brand/cx'
import { Button as PrimitiveButton, type ButtonVariant } from './primitives'

type Variant = 'primary' | 'ghost' | 'danger'

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  loading?: boolean
}

// Nomes legados → variantes do primitivo. O 'ghost' daqui sempre teve borda,
// por isso vira secondary (o ghost do primitivo é sem borda).
const VARIANT: Record<Variant, ButtonVariant> = {
  primary: 'primary',
  ghost: 'secondary',
  danger: 'destructive',
}

// Métricas do botão legado (30px), mantidas no mesmo layer `utilities` de antes para que
// os overrides de quem chama se comportem igual; a Wave 2 migra o call site direto para o primitivo.
const LEGACY_METRICS = 'gap-1.5 px-4 py-1.5 text-sm'

// O ghost antigo era texto dim que clareava no hover; o secondary do primitivo não é.
const LEGACY_GHOST_TEXT = 'text-text-dim enabled:hover:text-text'

// Adaptador fino sobre primitives/Button; os call sites não mudam.
export function Button({ variant = 'primary', type = 'submit', className, ...rest }: Props) {
  // type 'submit' por default: este botão nunca setou type e herdava o default
  // HTML. Mantido para que um uso dentro de <form> sem type continue enviando.
  return (
    <PrimitiveButton
      variant={VARIANT[variant]}
      size="md"
      type={type}
      className={cx(LEGACY_METRICS, variant === 'ghost' && LEGACY_GHOST_TEXT, className)}
      {...rest}
    />
  )
}
