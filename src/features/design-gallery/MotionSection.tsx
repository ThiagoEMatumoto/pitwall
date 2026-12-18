import { useMemo, useState } from 'react'
import { Play } from 'lucide-react'
import { Button } from '@/components/ui/primitives'
import { cx } from '@/features/brand'
import { DURATIONS, EASES } from './catalog'
import { GallerySection, TokenLabel } from './GallerySection'
import { readRootVar } from './hooks'

function Track({ ease, moved }: { ease: (typeof EASES)[number]; moved: boolean }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] items-center gap-g4">
      <TokenLabel
        name={`ease-${ease.name}`}
        value={`${ease.duration}: ${readRootVar(ease.duration)}`}
      />
      <div className="relative h-g6 rounded-control bg-surface-2">
        {/* A pista interna desconta a largura da bolinha: translate-x-full a leva até o fim. */}
        <div className="absolute inset-y-0 left-0 right-g6">
          <div
            className={cx(
              'h-full w-full transition-transform',
              ease.className,
              moved ? 'translate-x-full' : 'translate-x-0',
            )}
          >
            <span className="block size-g6 rounded-full bg-accent shadow-elevation-1" />
          </div>
        </div>
      </div>
    </div>
  )
}

export function MotionSection() {
  const [moved, setMoved] = useState(false)
  const durations = useMemo(() => DURATIONS.map((d) => `${d}: ${readRootVar(d)}`), [])
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  return (
    <GallerySection
      id="motion"
      title="Motion"
      description="standard: movimento dentro da tela · enter: algo aparece · exit: algo some · springs em linear()."
    >
      <div className="flex flex-wrap items-center gap-g4">
        <Button variant="primary" onClick={() => setMoved((m) => !m)}>
          <Play aria-hidden className="size-g4" />
          Play
        </Button>
        <span className="font-mono text-label text-text-dim">{durations.join(' · ')}</span>
      </div>

      <div className="mt-g4 flex flex-col gap-g3">
        {EASES.map((e) => (
          <Track key={e.name} ease={e} moved={moved} />
        ))}
      </div>

      <p className="mt-g4 text-ui text-text-dim">
        Com prefers-reduced-motion: reduce, as três durações viram 0ms e a bolinha salta direto para
        o fim. Neste sistema:{' '}
        <span data-testid="gallery-reduced-motion" className="text-text">
          {reducedMotion ? 'ativo' : 'inativo'}
        </span>
        .
      </p>
    </GallerySection>
  )
}
