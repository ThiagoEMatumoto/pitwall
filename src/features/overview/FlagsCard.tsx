import { useMemo, useState } from 'react'
import { cx } from '@/features/brand'
import { navigateToTask } from '@/lib/nav'
import { useAppStore } from '@/store/appStore'
import { selectUrgentTasks } from '../../../shared/home-selectors'
import type { OverviewPendingTask } from '../../../shared/types/ipc'
import { HOME_CARD, SectionLabel } from './home-ui'
import { TASK_FLAG_META, taskFlag } from './tower-model'

const FLAGS_LIMIT = 4

// Bandeiras = tarefas urgentes (selectUrgentTasks): vencidas → vencem hoje → em
// andamento, cada uma com o rótulo escrito ao lado da bandeira. A lista inteira
// fica em Tarefas ("Ver tudo"). self-start: na coluna ao lado da Torre o card
// tem a altura do conteúdo, não a da Torre.
export function FlagsCard({ pending }: { pending: OverviewPendingTask[] }) {
  const setArea = useAppStore((s) => s.setArea)
  // "now" congelado por montagem: a urgência fica coerente na lista.
  const [now] = useState(() => Date.now())
  const urgent = useMemo(
    () => selectUrgentTasks(pending, now).slice(0, FLAGS_LIMIT),
    [pending, now],
  )

  return (
    <section
      data-testid="flags-card"
      className={cx(HOME_CARD, 'flex flex-col self-start overflow-hidden')}
    >
      <header className="flex items-baseline justify-between gap-g3 px-g5 pb-g4 pt-g5">
        <SectionLabel>Bandeiras</SectionLabel>
        <button
          type="button"
          data-testid="flags-see-all"
          onClick={() => setArea('tasks')}
          className="focus-ring text-ui text-[var(--color-text-dim)] transition hover:text-[var(--color-text)]"
        >
          Ver tudo →
        </button>
      </header>
      {urgent.length === 0 ? (
        <p className="border-t border-[var(--color-hairline)] px-g5 py-g6 text-center text-ui text-[var(--color-text-dim)]">
          Nada vencido nem em andamento.
        </p>
      ) : (
        <ul>
          {urgent.map((task) => {
            const meta = TASK_FLAG_META[taskFlag(task.dueDate, now)]
            return (
              <li key={task.id}>
                <button
                  type="button"
                  data-testid="flag-row"
                  onClick={() => navigateToTask(task.id)}
                  title={task.title}
                  className="focus-ring flex w-full items-center gap-g3 border-t border-[var(--color-hairline)] px-g5 py-g3 text-left transition-colors hover:bg-[var(--color-fill-hover)]"
                >
                  <FlagIcon className={meta.className} />
                  <span className="min-w-0 flex-1 truncate text-ui text-[var(--color-text)]">
                    {task.title}
                  </span>
                  <span className={cx('shrink-0 text-caption font-semibold', meta.className)}>
                    {meta.label}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function FlagIcon({ className }: { className: string }) {
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 16 16"
      className={cx('shrink-0', className)}
    >
      <rect x="2" y="1" width="1.6" height="14" rx="0.8" className="fill-[var(--color-text-dim)]" />
      <path d="M3.6 2h9.4l-2 3 2 3H3.6z" fill="currentColor" />
    </svg>
  )
}
