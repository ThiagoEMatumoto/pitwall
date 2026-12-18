import { useState } from 'react'
import { cx } from '@/features/brand'
import { LIVENESS_META, STATUS_META as FEATURE_STATUS_META } from '@/features/features/status'
import { useLoopSnapshots } from '@/features/features/useLoopSnapshots'
import { relativeTime } from '@/lib/time'
import { useAppStore } from '@/store/appStore'
import { useFeaturesStore } from '@/store/featuresStore'
import { isStalledFeature } from '../../../shared/home-selectors'
import type { OverviewFeatureActivity } from '../../../shared/types/ipc'
import { SectionLabel } from './home-ui'
import { usePinnedFeatures } from './usePinnedFeatures'

const FOCUS_LIMIT = 3

interface FocusItem {
  id: string
  title: string
  dotColor: string
  label: string
  labelColor: string
  description: string
  onOpen?: () => void
}

// Faixa "Features em foco": as fixadas, com vitalidade e pulso do loop. Sem pin
// nenhum, cai na atividade real das features de trabalho (como o card do grid).
export function FeaturesFocus({ features }: { features: OverviewFeatureActivity[] }) {
  const setArea = useAppStore((s) => s.setArea)
  const [now] = useState(() => Date.now())
  const pinned = usePinnedFeatures().slice(0, FOCUS_LIMIT)
  const snapshots = useLoopSnapshots(pinned.map((f) => f.id))

  const openFeature = (id: string) => {
    void useFeaturesStore.getState().select(id)
    setArea('features')
  }

  const items: FocusItem[] =
    pinned.length > 0
      ? pinned.map((f) => {
          const snap = snapshots.get(f.id) ?? null
          const live = snap ? LIVENESS_META[snap.liveness] : null
          return {
            id: f.id,
            title: f.title,
            dotColor: live?.color ?? FEATURE_STATUS_META[f.status].color,
            label: live ? live.label.toUpperCase() : '—',
            labelColor: live?.color ?? 'var(--color-text-dim)',
            description: snap?.pulse?.body ?? 'sem pulso',
            onOpen: () => openFeature(f.id),
          }
        })
      : features.slice(0, FOCUS_LIMIT).map((f) => {
          const stalled = isStalledFeature(f, now)
          const meta = FEATURE_STATUS_META[f.status]
          const sessions = f.sessionCount === 1 ? '1 sessão' : `${f.sessionCount} sessões`
          return {
            id: f.id,
            title: f.title,
            dotColor: stalled ? 'var(--color-warning)' : meta.color,
            label: stalled ? 'PARADA' : meta.label.toUpperCase(),
            labelColor: stalled ? 'var(--color-warning)' : meta.color,
            description:
              f.lastSessionAt === null
                ? sessions
                : `${sessions} · ${relativeTime(f.lastSessionAt)}`,
            onOpen: () => openFeature(f.id),
          }
        })

  return (
    <section data-testid="features-focus">
      <header className="mb-g3 flex items-center justify-between">
        <SectionLabel>
          {pinned.length > 0 ? 'FEATURES EM FOCO' : 'FEATURES EM ANDAMENTO'}
        </SectionLabel>
        <button
          type="button"
          onClick={() => setArea('features')}
          className="focus-ring text-label text-[var(--color-text-dim)] transition hover:text-[var(--color-text)]"
        >
          ver todas →
        </button>
      </header>
      {items.length === 0 ? (
        <p className="border-t border-[var(--color-hairline)] py-g4 text-ui text-[var(--color-text-dim)]">
          Nenhuma feature em foco nem em andamento.
        </p>
      ) : (
        <ul className="grid grid-cols-1 border-t border-[var(--color-hairline)] @xl/home:grid-cols-3">
          {items.map((item, i) => (
            <li
              key={item.id}
              className={cx(
                'min-w-0',
                i > 0 && '@xl/home:border-l @xl/home:border-[var(--color-hairline)]',
              )}
            >
              <button
                type="button"
                data-testid="focus-feature"
                data-feature-id={item.id}
                onClick={item.onOpen}
                className={cx(
                  'focus-ring flex w-full flex-col gap-g1 py-g3 text-left transition-colors hover:bg-[var(--color-fill-hover)]',
                  i === 0 ? 'pr-g6' : 'px-g6',
                )}
              >
                <span className="flex min-w-0 items-center gap-g2">
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: item.dotColor }}
                  />
                  <span className="min-w-0 truncate text-body font-semibold text-[var(--color-text)]">
                    {item.title}
                  </span>
                  <span
                    className="ml-auto shrink-0 text-caption font-bold tracking-[0.08em]"
                    style={{ color: item.labelColor }}
                  >
                    {item.label}
                  </span>
                </span>
                <span className="line-clamp-2 text-ui text-[var(--color-text-dim)]">
                  {item.description}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
