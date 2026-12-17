import type { ButtonHTMLAttributes } from 'react'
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

// Adaptador fino sobre primitives/Button; os call sites não mudam.
export function Button({ variant = 'primary', type = 'submit', ...rest }: Props) {
  // type 'submit' por default: este botão nunca setou type e herdava o default
  // HTML. Mantido para que um uso dentro de <form> sem type continue enviando.
  return <PrimitiveButton variant={VARIANT[variant]} size="md" type={type} {...rest} />
}
