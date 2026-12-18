import { useMemo } from 'react'
import { ELEVATIONS, RADII, SPACING } from './catalog'
import { GallerySection, TokenLabel } from './GallerySection'
import { readRootVar } from './hooks'

export function SpacingSection() {
  const values = useMemo(() => SPACING.map((s) => readRootVar(`--spacing-${s.name}`)), [])
  return (
    <GallerySection
      id="spacing"
      title="Espaçamento"
      description="Grade de 4: gN = N × 4px. Vale para p, m, gap, inset, w, h e size (p-g4 = 16px)."
    >
      <div className="flex flex-col gap-g2">
        {SPACING.map((s, i) => (
          <div key={s.name} className="grid grid-cols-[8rem_1fr] items-center gap-g4">
            <TokenLabel name={s.name} value={values[i]} />
            <span className={`${s.className} h-g4 rounded-control bg-accent`} />
          </div>
        ))}
      </div>
    </GallerySection>
  )
}

export function RadiusSection() {
  const values = useMemo(() => RADII.map((r) => readRootVar(`--radius-${r.name}`)), [])
  return (
    <GallerySection id="radius" title="Raios" description="Quatro raios por papel do elemento.">
      <div className="grid grid-cols-4 gap-g4">
        {RADII.map((r, i) => (
          <div key={r.name} className="flex flex-col gap-g2">
            <div className={`${r.className} h-g16 border border-hairline bg-surface-2`} />
            <TokenLabel name={r.className} value={values[i]} />
            <span className="text-caption text-text-dim">{r.use}</span>
          </div>
        ))}
      </div>
    </GallerySection>
  )
}

export function ElevationSection() {
  return (
    <GallerySection
      id="elevation"
      title="Elevação"
      description="Sombra curta + difusa + realce interno de 1px no topo, que separa as camadas no escuro."
    >
      <div className="grid grid-cols-3 gap-g8 rounded-panel bg-surface p-g8">
        {ELEVATIONS.map((e) => (
          <div
            key={e.name}
            className={`${e.className} flex h-g16 flex-col justify-center rounded-card bg-surface-2 px-g4`}
          >
            <span className="font-mono text-label text-text">{e.className}</span>
            <span className="text-caption text-text-dim">{e.use}</span>
          </div>
        ))}
      </div>
    </GallerySection>
  )
}
