import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { buttonClasses, type ButtonVariant } from '@/components/ui/primitives/button-classes'
import { cx } from './cx'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
type Size = 'sm' | 'md'

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  variant?: Variant
  size?: Size
  children: ReactNode
  className?: string
}

const VARIANT: Record<Variant, ButtonVariant> = {
  primary: 'primary',
  secondary: 'secondary',
  ghost: 'ghost',
  danger: 'destructive',
}

// Métricas do botão legado, mantidas no mesmo layer `utilities` de antes para que os
// overrides de quem chama se comportem igual; a Wave 2 migra o call site direto para o primitivo.
const LEGACY_SIZE: Record<Size, string> = {
  sm: 'gap-1.5 px-3 py-1 text-xs',
  md: 'gap-2 px-4 py-2 text-sm',
}

// O ghost legado clareava para surface-2 no hover; o primitivo usa fill-hover.
const LEGACY_GHOST_HOVER = 'enabled:hover:bg-surface-2'

// Compõe as classes do primitivo em vez de renderizá-lo: o legado não leva
// pw-btn-intrinsic (encolhia e herdava white-space).
export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  disabled,
  className,
  ...rest
}: Props) {
  const primitiveVariant = VARIANT[variant]
  return (
    <button
      type={type}
      {...rest}
      disabled={disabled}
      data-variant={primitiveVariant}
      data-size={size}
      className={cx(
        buttonClasses(primitiveVariant, size),
        LEGACY_SIZE[size],
        // Antes só o primary era medium; o primitivo põe 500 em todas as variantes.
        variant !== 'primary' && 'font-normal',
        variant === 'ghost' && LEGACY_GHOST_HOVER,
        disabled && 'pointer-events-none',
        className,
      )}
    />
  )
}
