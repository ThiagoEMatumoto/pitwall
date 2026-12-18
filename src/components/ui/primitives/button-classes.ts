export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive'
export type ButtonSize = 'sm' | 'md'

// O visual mora em src/styles/components.css (@layer components): qualquer
// utilitário no className do caller vence sem !important.
export const BUTTON_BASE = 'pw-btn'

// flex-shrink/nowrap/user-select ficam fora de pw-btn: os adaptadores legados
// compõem com buttonClasses() e não podem herdar isso (ver components.css).
export const BUTTON_INTRINSIC = 'pw-btn-intrinsic'

export const ICON_BUTTON_BASE = 'pw-btn pw-icon-btn'

export const BUTTON_SIZE: Record<ButtonSize, string> = {
  sm: 'pw-btn-sm',
  md: 'pw-btn-md',
}

export const ICON_BUTTON_SIZE: Record<ButtonSize, string> = {
  sm: 'pw-icon-btn-sm',
  md: 'pw-icon-btn-md',
}

export const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: 'pw-btn-primary',
  secondary: 'pw-btn-secondary',
  ghost: 'pw-btn-ghost',
  destructive: 'pw-btn-destructive',
}

// Visual de variante + tamanho, sem BUTTON_INTRINSIC.
export function buttonClasses(variant: ButtonVariant, size: ButtonSize): string {
  return `${BUTTON_BASE} ${BUTTON_SIZE[size]} ${BUTTON_VARIANT[variant]}`
}
