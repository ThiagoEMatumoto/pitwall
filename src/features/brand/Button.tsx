import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Button as PrimitiveButton, type ButtonVariant } from '@/components/ui/primitives'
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

// Adaptador fino sobre primitives/Button; os call sites não mudam.
export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  className,
  ...rest
}: Props) {
  return (
    <PrimitiveButton
      variant={VARIANT[variant]}
      size={size}
      type={type}
      // Antes só o primary era medium; o primitivo põe 500 em todas as variantes.
      className={cx(LEGACY_SIZE[size], variant !== 'primary' && 'font-normal', className)}
      {...rest}
    />
  )
}
