import { Clock, TerminalSquare } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import type { ChatFallbackKind } from '../../../../shared/chat/fallback'
import type { PendingInteractive } from './chat-logic'
import { useChatFallback } from './useChatFallback'

// "Espera você" tem um matiz só, o mesmo da borda do card de decisão: borda e
// relógio em flag-attention-fill (marca), texto em flag-attention (AA). Sem ponto
// pulsando: o relógio já diz que é espera.
const ATTENTION_BANNER =
  'flex items-center gap-g2 rounded-control border border-[var(--color-flag-attention-fill)] bg-[var(--color-surface)] px-g4 py-g3 text-ui text-[var(--color-flag-attention)]'

export function ChatWaitBanners({
  pendingPrompt,
  waitInTerminal,
  onToggleMode,
  menuKind = 'unknown',
}: {
  pendingPrompt: PendingInteractive | null
  waitInTerminal: boolean
  onToggleMode?: () => void
  // Menu parseado que o chat não soube mostrar (sem menu = 'unknown').
  menuKind?: ChatFallbackKind
}) {
  // Os banners só aparecem quando o fallback é estável, a mesma condição que o conta: um
  // 'waiting' transitório (diálogo da CLI que acabou de fechar) não pisca na tela.
  const showPending = useChatFallback(pendingPrompt?.kind ?? null, 'pending-without-menu')
  const showUnrecognized = useChatFallback(waitInTerminal ? menuKind : null, 'wait-in-terminal')
  // Só sobra o que nem o parser tolerante leu: o chat diz isso e deixa um link discreto
  // pro terminal (contado em useChatFallback — se virar regra, o contador mostra).
  const terminalLink = onToggleMode && (
    <button
      type="button"
      data-testid="chat-wait-open-terminal"
      onClick={onToggleMode}
      className="flex shrink-0 items-center gap-g1 text-caption text-[var(--color-text-dim)] underline hover:text-[var(--color-text)] focus-ring"
    >
      <Icon as={TerminalSquare} size={12} />
      Abrir terminal
    </button>
  )
  return (
    <>
      {pendingPrompt && showPending && (
        <div className={ATTENTION_BANNER}>
          <Icon as={Clock} size={14} className="shrink-0 text-[var(--color-flag-attention-fill)]" />
          <span className="flex-1">
            {pendingPrompt.kind === 'plan'
              ? 'Claude está aguardando sua aprovação do plano, mas o diálogo não foi lido da tela.'
              : 'Claude está aguardando sua resposta, mas a pergunta não foi lida da tela.'}
          </span>
          {terminalLink}
        </div>
      )}
      {showUnrecognized && (
        <div
          data-testid="chat-wait-unrecognized"
          className={ATTENTION_BANNER}
        >
          <Icon as={Clock} size={14} className="shrink-0 text-[var(--color-flag-attention-fill)]" />
          <span className="flex-1">Claude está esperando você numa tela que o chat não reconheceu.</span>
          {terminalLink}
        </div>
      )}
    </>
  )
}
