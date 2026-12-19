import { useEffect, useMemo } from 'react'
import { Crown } from 'lucide-react'
import { Button } from '@/components/ui/primitives'
import { Icon } from '@/components/ui/Icon'
import { Kbd } from '@/components/ui/ShortcutHints'
import { SWITCH_DEBOUNCE_MS, useSettled } from '@/features/session-canvas/MotherDock'
import { Terminal } from '@/features/sessions/Terminal'
import { useTerminalLease } from '@/features/sessions/terminal-lease'
import { liveSessionLabel } from '@/features/session-switcher/session-label'
import { sessionFromLiveSession, useAppStore } from '@/store/appStore'
import { useLiveSessionCore } from '@/store/live-session-selectors'
import { stripUnsafeDisplay } from '../../../shared/tui/permission-request'
import { EXEC_LABEL } from './room-labels'
import type { RoomMotherTab } from './room-model'
import { ExecDot, HOSTED_FOCUS_CONTROLS } from './room-ui'

export type MotherMode = 'chat' | 'terminal'

interface Props {
  mothers: RoomMotherTab[]
  motherId: string
  mode: MotherMode
  // Coluna ativa do split: filete + aria-current; os atalhos da sala agem nela.
  active: boolean
  onToggleMode: () => void
  onFocus: (sessionId: string) => void
  onPeek: (sessionId: string) => void
}

// Centro da Room: o chat ao vivo da mãe (o mesmo Terminal do MotherDock, em modo
// chat). Segura a lease 'room' da PTY: a aba mostra "Aberta na Room" e uma modal
// por cima toma a PTY e a devolve ao fechar.
export function RoomMotherPane({
  mothers,
  motherId,
  mode,
  active,
  onToggleMode,
  onFocus,
  onPeek,
}: Props) {
  // Trocar de tab remonta o xterm e manda resize: espera o clique assentar.
  const shownId = useSettled(motherId, SWITCH_DEBOUNCE_MS)
  const core = useLiveSessionCore(shownId)
  const live = core && core.status !== 'ended' ? core : null
  const tab = mothers.find((m) => m.sessionId === shownId) ?? null
  // O Terminal usa startedAt (= lastActivityAt) só para a saída em < 3s: lido do
  // store quando o core muda, sem assinar o tick que reescreve o campo.
  const session = useMemo(() => {
    if (!live) return null
    const at = useAppStore.getState().liveSessions.find((l) => l.id === live.id)?.lastActivityAt
    return sessionFromLiveSession({ ...live, lastActivityAt: at }, null)
  }, [live])

  useEffect(() => {
    if (!shownId) return
    const lease = useTerminalLease.getState()
    lease.acquire(shownId, 'room')
    return () => useTerminalLease.getState().release(shownId, 'room')
  }, [shownId])

  if (!shownId || !live || !session) {
    return (
      <section
        data-testid="room-mother-connecting"
        aria-busy
        className="flex min-h-0 flex-1 items-center justify-center text-ui text-[var(--color-text-dim)]"
      >
        Ligando a sessão-mãe…
      </section>
    )
  }

  const title = tab?.title ?? stripUnsafeDisplay(liveSessionLabel(live))
  const repo = tab?.repoLabel ?? live.repo?.label ?? ''
  return (
    <section
      data-testid="room-mother"
      data-session-id={shownId}
      data-mode={mode}
      aria-current={active ? 'true' : undefined}
      aria-label={`Sessão-mãe ${title}`}
      onFocusCapture={() => !active && onFocus(shownId)}
      onMouseDownCapture={() => !active && onFocus(shownId)}
      className={`@container flex min-h-0 min-w-0 flex-1 flex-col border-t-2 ${
        active ? 'border-hairline' : 'border-transparent'
      }`}
    >
      <header className="@container flex min-w-0 items-center gap-g2 overflow-hidden border-b border-[var(--color-border)] px-g4 py-g2">
        <Icon as={Crown} size={14} className="shrink-0 text-text-dim" />
        <span className="min-w-g20 truncate text-body font-semibold" data-testid="room-mother-title">
          {title}
        </span>
        {repo && (
          <span className="min-w-0 truncate font-mono text-label text-[var(--color-text-dim)] @max-[46rem]:hidden">
            {repo}
          </span>
        )}
        {tab && (
          <span
            className="flex shrink-0 items-center gap-g1 text-label text-[var(--color-text-dim)]"
            data-testid="room-mother-status"
          >
            <ExecDot
              exec={tab.exec}
              color={tab.waitingOnHuman ? 'var(--color-text-dim)' : undefined}
            />
            <span className="@max-[37rem]:sr-only">
              {tab.waitingOnHuman ? 'esperando você' : EXEC_LABEL[tab.exec]}
            </span>
          </span>
        )}
        <span className="ml-auto" />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onPeek(shownId)}
          aria-label={`Peek em ${title}`}
          data-testid="room-mother-peek"
        >
          Peek
        </Button>
        <div
          role="group"
          aria-label="Modo da mãe"
          className="flex shrink-0 overflow-hidden rounded-control border border-[var(--color-border)]"
        >
          {(['chat', 'terminal'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              title="Ctrl+."
              data-testid={`room-mother-mode-${m}`}
              onClick={() => mode !== m && onToggleMode()}
              className={`focus-ring px-g2 py-g1 text-label transition-colors duration-(--duration-fast) ${
                mode === m
                  ? 'bg-[var(--color-surface-2)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-dim)] hover:bg-fill-hover hover:text-text active:bg-fill-active'
              }`}
            >
              {m === 'chat' ? 'Chat' : 'Terminal'}
            </button>
          ))}
        </div>
      </header>
      {tab?.waitingOnHuman && (
        <div
          role="status"
          data-testid="room-mother-waiting"
          title={`${title} está esperando sua resposta no pedido. Responda para ela seguir.`}
          className="truncate border-b border-hairline px-g4 py-g1 text-label text-text-dim"
        >
          {title} está esperando sua resposta no pedido. Responda para ela seguir.
        </div>
      )}
      <div className={`relative min-h-0 flex-1 ${HOSTED_FOCUS_CONTROLS}`}>
        <div className="absolute inset-0 flex flex-col">
          <Terminal
            key={shownId}
            session={session}
            repoLabel={live.repo?.label ?? 'Avulsa'}
            repoPath={live.repo?.path ?? ''}
            projectName={live.projectName ?? ''}
            projectIcon={live.projectIcon}
            projectColor={live.projectColor}
            mode={mode}
            chrome="bare"
            leaseHost="room"
            onToggleMode={onToggleMode}
            // Encerrar a mãe pela TUI: a Room volta sozinha ao estado sem mãe.
            onClose={() => {}}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-g3 border-t border-[var(--color-border)] px-g4 py-g1 text-caption text-[var(--color-text-dim)] @max-[40rem]:hidden">
        <span>
          <Kbd>/</Kbd> focar composer
        </span>
        <span>
          <Kbd>J</Kbd> <Kbd>K</Kbd> navegar fila
        </span>
        <span>
          <Kbd>1</Kbd> <Kbd>2</Kbd> <Kbd>3</Kbd> responder pedido
        </span>
        <span>
          <Kbd>Ctrl</Kbd>+<Kbd>.</Kbd> Chat⇄Terminal
        </span>
      </div>
    </section>
  )
}

// A partir da 4ª mãe: as excedentes viram botões na borda; clicar troca de lugar
// com a coluna ativa.
export function MotherOverflow({
  mothers,
  onSwap,
}: {
  mothers: RoomMotherTab[]
  onSwap: (sessionId: string) => void
}) {
  return (
    <div
      role="group"
      aria-label="Mais mães nesta feature"
      data-testid="room-mother-overflow"
      className="flex shrink-0 flex-col gap-g1 border-l border-[var(--color-border)] p-g1 @max-[60rem]:flex-row @max-[60rem]:border-l-0 @max-[60rem]:border-t"
    >
      {mothers.map((m) => (
        <button
          key={m.sessionId}
          type="button"
          data-testid="room-mother-tab"
          data-session-id={m.sessionId}
          onClick={() => onSwap(m.sessionId)}
          title={m.purpose ?? m.title}
          aria-label={`Trazer ${m.title} para o split`}
          className="focus-ring flex max-w-[160px] items-center gap-g1 rounded-control border border-[var(--color-border)] px-g2 py-g0h text-label text-[var(--color-text-dim)] transition-colors duration-(--duration-fast) hover:bg-fill-hover active:bg-fill-active hover:text-text"
        >
          <Icon as={Crown} size={11} className="shrink-0" />
          {m.waitingOnHuman && (
            <span
              aria-label="esperando você"
              className="h-g1 w-g1 shrink-0 rounded-full bg-text-dim"
            />
          )}
          <span className="truncate">{m.title}</span>
        </button>
      ))}
    </div>
  )
}
