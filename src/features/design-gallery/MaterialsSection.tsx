import { useState } from 'react'
import { Button } from '@/components/ui/primitives'
import { cx } from '@/features/brand'
import { MATERIALS } from './catalog'
import { GallerySection } from './GallerySection'
import { readRootVar } from './hooks'

// Listras e texto atrás do vidro, só com tokens, para o blur do floating aparecer.
const BACKDROP = {
  backgroundImage:
    'repeating-linear-gradient(135deg, var(--color-accent) 0 var(--spacing-g4), var(--color-bg) var(--spacing-g4) var(--spacing-g8), var(--color-accent2) var(--spacing-g8) var(--spacing-g12), var(--color-text) var(--spacing-g12) var(--spacing-g16))',
}

export function MaterialsSection() {
  const [grain, setGrain] = useState(false)
  const gpuOff = document.documentElement.classList.contains('gpu-off')

  return (
    <GallerySection
      id="materials"
      title="Materiais"
      description="Blur só no floating. Sem GPU (html.gpu-off) ou sem suporte a backdrop-filter, o floating vira sólido."
    >
      <div className="flex flex-wrap items-center gap-g4">
        <Button size="sm" aria-pressed={grain} onClick={() => setGrain((g) => !g)}>
          {grain ? 'Grão: ligado' : 'Grão: desligado'}
        </Button>
        <span data-testid="gallery-gpu-off" className="font-mono text-label text-text-dim">
          html.gpu-off: {gpuOff ? 'sim (floating sólido)' : 'não (floating com blur)'}
        </span>
      </div>

      <div className="mt-g4 grid grid-cols-3 gap-g4">
        {MATERIALS.map((m) => (
          <div
            key={m.name}
            className={cx(m.className, grain && 'material-grain', 'rounded-panel p-g4')}
          >
            <p className="font-mono text-label text-text">{m.className}</p>
            <p className="mt-g1 text-caption text-text-dim">{m.use}</p>
          </div>
        ))}
      </div>

      <div className="relative mt-g4 h-64 overflow-hidden rounded-panel" style={BACKDROP}>
        <p className="absolute left-g6 top-g6 text-display text-text">Texto atrás do vidro</p>
        <div
          className={cx(
            'material-floating shadow-elevation-3 absolute inset-y-g8 left-1/3 right-g8 rounded-sheet p-g6',
            grain && 'material-grain',
          )}
        >
          <p className="text-headline text-text">material-floating</p>
          <p className="mt-g1 text-ui text-text-dim">
            As listras à esquerda ficam nítidas; as daqui passam borradas.
          </p>
          <p className="mt-g2 font-mono text-caption text-text-dim">
            {readRootVar('--material-floating')}
            <br />
            backdrop-filter: {readRootVar('--material-floating-blur')}
          </p>
        </div>
      </div>
    </GallerySection>
  )
}
