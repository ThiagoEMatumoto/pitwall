export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive'
export type ButtonSize = 'sm' | 'md'

// O visual mora em src/styles/components.css (@layer components): qualquer
// utilitário no className do caller vence sem !important.
export const BUTTON_BASE = 'pw-btn'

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
