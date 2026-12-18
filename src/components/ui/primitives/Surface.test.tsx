import type { ReactElement } from 'react'
import { render } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { Surface, type Material } from './Surface'

function surfaceClasses(ui: ReactElement): string {
  const { container } = render(ui)
  return (container.firstElementChild as HTMLElement).className
}

describe('Surface', () => {
  it.each<[Material, string | null]>([
    ['base', null],
    ['elevated', 'shadow-elevation-1'],
    ['floating', 'shadow-elevation-3'],
  ])('material %s tem elevação default %s', (material, shadow) => {
    const classes = surfaceClasses(<Surface material={material} />)
    expect(classes).toContain(`material-${material}`)
    if (shadow) expect(classes).toContain(shadow)
    else expect(classes).not.toContain('shadow-elevation')
  })

  it('default: elevated, elevação 1, radius card, sem grão', () => {
    const classes = surfaceClasses(<Surface />)
    expect(classes).toContain('material-elevated')
    expect(classes).toContain('shadow-elevation-1')
    expect(classes).toContain('rounded-card')
    expect(classes).not.toContain('material-grain')
  })

  it('elevation explícita sobrepõe o default (inclusive 0)', () => {
    expect(surfaceClasses(<Surface material="floating" elevation={0} />)).not.toContain(
      'shadow-elevation',
    )
    expect(surfaceClasses(<Surface material="base" elevation={2} />)).toContain(
      'shadow-elevation-2',
    )
  })

  it('radius, grain e className do caller', () => {
    const classes = surfaceClasses(<Surface radius="sheet" grain className="caller" />)
    expect(classes).toContain('rounded-sheet')
    expect(classes).toContain('material-grain')
    expect(classes.split(' ').at(-1)).toBe('caller')
  })
})
