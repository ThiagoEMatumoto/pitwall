import { cx } from './cx'

interface Props {
  /** Preenchimento 0..100. */
  percent: number
  /** Rótulo curto à esquerda (ex.: "ctx", "5h", "7d"). */
  label?: string
  /** Texto à direita (ex.: "42%"). Se ausente, nenhum valor é exibido. */
  value?: string
  /** Nome acessível quando o rótulo visível fica de fora (o caller já o mostra). */
  ariaLabel?: string
  className?: string
  /** brand: cor da marca por limiar. quiet: neutro, só avisa a partir de 85%. */
  tone?: 'brand' | 'quiet'
}

const TOTAL = 10

function brandColor(percent: number): string {
  if (percent >= 90) return 'var(--color-danger)'
  if (percent >= 70) return 'var(--color-warning)'
  return 'var(--color-accent)'
}

// "Blocos de Medida": 10 blocos ▮/▯ (JetBrains Mono) representando percent 0..100.
// brand: accent <70, atenção 70–89, bandeira 90+. quiet: preenchidos no text-dim
// (warning a partir de 85%) e vazios na hairline. Números tabulares.
export function MeasureBlocks({
  percent,
  label,
  value,
  className,
  ariaLabel,
  tone = 'brand',
}: Props) {
  const clamped = Math.max(0, Math.min(100, percent))
  const filled = Math.round((clamped / 100) * TOTAL)
  const blocksClass = 'tabular-nums leading-none tracking-[-0.5px]'

  return (
    <div
      className={cx('flex items-center gap-2 font-mono text-xs', className)}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      aria-label={ariaLabel ?? label ?? 'medida'}
    >
      {label && (
        <span className="uppercase tracking-wide text-[var(--color-text-dim)]">{label}</span>
      )}
      {tone === 'quiet' ? (
        <span aria-hidden className={blocksClass}>
          <span style={{ color: clamped >= 85 ? 'var(--color-warning)' : 'var(--color-text-dim)' }}>
            {'▮'.repeat(filled)}
          </span>
          <span style={{ color: 'var(--color-hairline)' }}>{'▯'.repeat(TOTAL - filled)}</span>
        </span>
      ) : (
        <span aria-hidden className={blocksClass} style={{ color: brandColor(clamped) }}>
          {'▮'.repeat(filled) + '▯'.repeat(TOTAL - filled)}
        </span>
      )}
      {value && <span className="tabular-nums text-[var(--color-text-dim)]">{value}</span>}
    </div>
  )
}
