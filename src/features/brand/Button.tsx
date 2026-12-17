import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Button as PrimitiveButton, type ButtonVariant } from '@/components/ui/primitives'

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

// Adaptador fino sobre primitives/Button; os call sites não mudam.
export function Button({ variant = 'secondary', size = 'md', type = 'button', ...rest }: Props) {
  return <PrimitiveButton variant={VARIANT[variant]} size={size} type={type} {...rest} />
}
