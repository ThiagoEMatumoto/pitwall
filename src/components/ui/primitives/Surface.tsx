import { forwardRef, type HTMLAttributes } from 'react'
import { cx } from '@/features/brand/cx'

export type Material = 'base' | 'elevated' | 'floating'
export type Elevation = 0 | 1 | 2 | 3
export type SurfaceRadius = 'control' | 'card' | 'panel' | 'sheet'

export interface SurfaceProps extends HTMLAttributes<HTMLDivElement> {
  material?: Material
  elevation?: Elevation
  radius?: SurfaceRadius
  grain?: boolean
}

// Strings completas: o Tailwind só gera o que acha literalmente no código.
const MATERIAL: Record<Material, string> = {
  base: 'material-base',
  elevated: 'material-elevated',
  floating: 'material-floating',
}

const ELEVATION: Record<Elevation, string | undefined> = {
  0: undefined,
  1: 'shadow-elevation-1',
  2: 'shadow-elevation-2',
  3: 'shadow-elevation-3',
}

const DEFAULT_ELEVATION: Record<Material, Elevation> = {
  base: 0,
  elevated: 1,
  floating: 3,
}

const RADIUS: Record<SurfaceRadius, string> = {
  control: 'rounded-control',
  card: 'rounded-card',
  panel: 'rounded-panel',
  sheet: 'rounded-sheet',
}

export const Surface = forwardRef<HTMLDivElement, SurfaceProps>(function Surface(
  { material = 'elevated', elevation, radius = 'card', grain = false, className, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      {...rest}
      className={cx(
        MATERIAL[material],
        ELEVATION[elevation ?? DEFAULT_ELEVATION[material]],
        RADIUS[radius],
        grain && 'material-grain',
        className,
      )}
    />
  )
})
