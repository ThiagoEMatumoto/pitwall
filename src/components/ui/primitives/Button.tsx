import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cx } from '@/features/brand/cx'
import {
  BUTTON_INTRINSIC,
  buttonClasses,
  type ButtonSize,
  type ButtonVariant,
} from './button-classes'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    disabled,
    type = 'button',
    className,
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-busy={loading || undefined}
      {...rest}
      disabled={disabled || loading}
      data-variant={variant}
      data-size={size}
      className={cx(buttonClasses(variant, size), BUTTON_INTRINSIC, className)}
    >
      {loading && (
        <span
          aria-hidden
          className="size-g3 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </button>
  )
})
