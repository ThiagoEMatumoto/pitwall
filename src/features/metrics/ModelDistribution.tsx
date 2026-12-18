import type { MetricsSnapshot } from '../../../shared/types/ipc'
import { fmtInt, fmtModelName } from './format'

type ModelRow = MetricsSnapshot['modelDistribution'][number]

const VISIBLE_MODELS = 5

function pluralize(n: number, singular: string, plural: string): string {
  return n === 1 ? singular : plural
}

// A barra é a fração das sessões da janela que usaram o modelo. Uma sessão
// multi-modelo conta em cada um, então as barras somadas podem passar de 100%.
export function ModelDistribution({
  models,
  totalSessions,
}: {
  models: ModelRow[]
  totalSessions: number
}) {
  const sorted = [...models].sort((a, b) => b.sessions - a.sessions)
  const visible = sorted.slice(0, VISIBLE_MODELS)
  const hiddenCount = sorted.length - visible.length

  return (
    <section
      aria-label="Modelos"
      className="flex flex-col gap-g3 rounded-panel border border-[var(--color-border)] bg-[var(--color-surface)] p-g4 lg:w-g80 lg:shrink-0"
    >
      <h2 className="text-caption text-[var(--color-text-dim)]">Modelos</h2>

      {visible.length === 0 ? (
        <p className="text-label text-[var(--color-text-dim)]">
          Nenhum modelo registrado na janela.
        </p>
      ) : (
        <ul className="flex flex-col gap-g2">
          {visible.map((m) => {
            const share = totalSessions > 0 ? Math.min(1, m.sessions / totalSessions) : 0
            return (
              <li key={m.model} data-testid="model-row" className="flex flex-col gap-g1">
                <div className="flex items-baseline justify-between gap-g2 text-label">
                  <span className="truncate text-[var(--color-text)]" title={m.model}>
                    {fmtModelName(m.model)}
                  </span>
                  <span className="numeric-tabular shrink-0 text-[var(--color-text-dim)]">
                    {fmtInt(m.sessions)} {pluralize(m.sessions, 'sessão', 'sessões')}
                  </span>
                </div>
                <span
                  aria-hidden
                  className="block h-g1 overflow-hidden rounded-full bg-[var(--color-surface-2)]"
                >
                  <span
                    className="block h-full rounded-full bg-[var(--color-accent-solid)]"
                    style={{ width: `${share * 100}%` }}
                  />
                </span>
              </li>
            )
          })}
        </ul>
      )}

      {hiddenCount > 0 && (
        <p className="numeric-tabular text-caption text-[var(--color-text-dim)]">
          +{hiddenCount} {pluralize(hiddenCount, 'outro', 'outros')}
        </p>
      )}
    </section>
  )
}
