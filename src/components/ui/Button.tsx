import type { ButtonHTMLAttributes } from 'react'
import { cx } from '@/features/brand/cx'
import { buttonClasses, type ButtonVariant } from './primitives/button-classes'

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

// Compõe as classes do primitivo em vez de renderizá-lo: o legado não leva
// pw-btn-intrinsic (encolhia e herdava white-space) e o spinner tem o tamanho antigo.
export function Button({
  variant = 'primary',
  type = 'submit',
  loading = false,
  disabled,
  className,
  children,
  ...rest
}: Props) {
  const primitiveVariant = VARIANT[variant]
  // type 'submit' por default: este botão nunca setou type e herdava o default
  // HTML. Mantido para que um uso dentro de <form> sem type continue enviando.
  return (
    <button
      type={type}
      aria-busy={loading || undefined}
      {...rest}
      disabled={disabled || loading}
      data-variant={primitiveVariant}
      data-size="md"
      className={cx(
        buttonClasses(primitiveVariant, 'md'),
        LEGACY_METRICS,
        variant === 'ghost' && LEGACY_GHOST_TEXT,
        className,
      )}
    >
      {loading && (
        <span
          aria-hidden
          className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </button>
  )
}
