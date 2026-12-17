import { useMemo } from 'react'
import { TYPE_SCALE } from './catalog'
import { GallerySection } from './GallerySection'
import { readRootVar } from './hooks'

const SAMPLE =
  'Três sessões do Claude Code avançam juntas enquanto o pit wall acompanha cada volta.'

function typeSpec(name: string): string {
  const v = (suffix: string) => readRootVar(`--text-${name}${suffix}`)
  const parts = [`${v('')} / ${v('--line-height')}`, `tracking ${v('--letter-spacing')}`]
  const weight = v('--font-weight')
  if (weight) parts.push(`peso ${weight}`)
  return parts.join(' · ')
}

export function TypographySection() {
  const specs = useMemo(() => TYPE_SCALE.map((t) => typeSpec(t.name)), [])
  const heroSpec = useMemo(() => typeSpec('hero'), [])

  return (
    <GallerySection
      id="typography"
      title="Tipografia"
      description="Escala 11/12/13/15/17/22/28 em px. ui é a base de controles e listas; body é o corpo de leitura."
    >
      <div className="flex flex-col divide-y divide-hairline">
        {TYPE_SCALE.map((t, i) => (
          <div
            key={t.name}
            className="grid grid-cols-[minmax(0,14rem)_1fr] items-baseline gap-g6 py-g3"
          >
            <span className="flex flex-col">
              <span className="font-mono text-label text-text">{t.className}</span>
              <span className="font-mono text-caption text-text-dim">{specs[i] || '—'}</span>
            </span>
            <p className={`${t.className} text-text`}>{SAMPLE}</p>
          </div>
        ))}
        <div
          data-testid="type-hero"
          className="grid grid-cols-[minmax(0,14rem)_1fr] items-baseline gap-g6 py-g3"
        >
          <span className="flex flex-col">
            <span className="font-mono text-label text-text">text-hero</span>
            <span className="font-mono text-caption text-text-dim">
              {heroSpec ? `${heroSpec} · Archivo wdth 125` : '—'}
            </span>
            <span className="text-caption text-text-dim">só no hero, fora da escala de UI</span>
          </span>
          <p className="text-hero">
            <span className="block text-text">Seu pit wall.</span>
            <span className="block text-text-hero-dim">
              Cada sessão na <span className="text-flag-attention">sua</span> volta.
            </span>
          </p>
        </div>
      </div>
    </GallerySection>
  )
}
