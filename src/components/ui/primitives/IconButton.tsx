import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '@/features/brand/cx'
import {
  BUTTON_INTRINSIC,
  BUTTON_VARIANT,
  ICON_BUTTON_BASE,
  ICON_BUTTON_SIZE,
  type ButtonSize,
  type ButtonVariant,
} from './button-classes'

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> {
  label: string
  icon: ReactNode
  variant?: Exclude<ButtonVariant, 'destructive'>
  size?: ButtonSize
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = 'ghost', size = 'md', type = 'button', title, className, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      {...rest}
      aria-label={label}
      title={title ?? label}
      data-variant={variant}
      data-size={size}
      className={cx(
        ICON_BUTTON_BASE,
        ICON_BUTTON_SIZE[size],
        BUTTON_VARIANT[variant],
        BUTTON_INTRINSIC,
        className,
      )}
    >
      {icon}
    </button>
  )
})
