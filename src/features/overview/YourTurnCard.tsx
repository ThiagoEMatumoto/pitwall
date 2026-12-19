import { Button, Surface } from '@/components/ui/primitives'
import { reasonMeta } from '@/features/session-switcher/AttentionPopover'
import { openAttentionItem, useAttentionQueue } from '@/features/session-switcher/useAttentionQueue'
import { openSessionByCc } from '@/features/sessions/open-session'
import { ElapsedText, useSessionLastText } from './home-live'
import { attentionActionLabel, attentionKindLabel, speechLines } from './tower-model'

// O topo da fila de atenção (a mesma do Alt+A): quem pede, por quê e a última
// fala. Os passos do plano não chegam ao renderer — a fala é o que há. A cor de
// atenção fica só no ponto: tingir fundo e borda deixava o card oliva no Claro.
export function YourTurnCard() {
  const item = useAttentionQueue()[0] ?? null
  const lines = speechLines(useSessionLastText(item?.sessionId ?? null), 3)

  if (!item) {
    return (
      <Surface
        material="base"
        radius="sheet"
        data-testid="your-turn-card"
        className="flex flex-col gap-g4 border border-[var(--color-hairline)] p-g5"
      >
        <span className="text-caption font-semibold text-[var(--color-text-dim)]">Sua vez</span>
        <p className="text-ui text-[var(--color-text-dim)]">Ninguém espera você agora.</p>
      </Surface>
    )
  }

  const reason = item.detail ? reasonMeta(item.detail).label : attentionKindLabel(item)
  // Filha da equipe: o primário abre o quick look; "Abrir sessão" leva à aba.
  const tabCc = item.kind === 'crew' ? item.ccSessionId : null

  return (
    <Surface
      material="elevated"
      elevation={2}
      radius="sheet"
      data-testid="your-turn-card"
      className="flex flex-col gap-g4 p-g5"
    >
      <div className="flex items-center gap-g2 text-caption font-semibold text-[var(--color-text)]">
        <span
          aria-hidden
          data-testid="your-turn-dot"
          className="size-g2 shrink-0 rounded-full bg-flag-attention-fill"
        />
        <span className="truncate">Sua vez{item.projectName ? ` · ${item.projectName}` : ''}</span>
        <span className="flex-1" />
        {item.since !== null && (
          <span className="shrink-0 font-normal numeric-tabular text-[var(--color-text-dim)]">
            há <ElapsedText since={item.since} />
          </span>
        )}
      </div>
      <div className="flex flex-col gap-g1">
        <h3 className="truncate text-headline text-[var(--color-text)]" title={item.title}>
          {item.title}
        </h3>
        <span className="text-ui text-[var(--color-text-dim)]">{reason}</span>
      </div>
      {lines.length > 0 && (
        <ul
          data-testid="your-turn-lines"
          className="flex flex-col gap-g1 text-ui text-[var(--color-text-dim)]"
        >
          {lines.map((line, i) => (
            <li key={i} className="truncate" title={line}>
              {line}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-g2">
        <Button variant="primary" size="sm" onClick={() => openAttentionItem(item)}>
          {attentionActionLabel(item)}
        </Button>
        {tabCc && (
          <Button variant="secondary" size="sm" onClick={() => openSessionByCc(tabCc)}>
            Abrir sessão
          </Button>
        )}
      </div>
    </Surface>
  )
}
