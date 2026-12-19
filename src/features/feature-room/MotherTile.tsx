import { memo, useEffect, useState, type KeyboardEvent } from 'react'
import { Crown, Maximize2, Pin } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { IconButton } from '@/components/ui/primitives'
import { peekAttentionItem } from '@/features/handoffs/peek-attention'
import { CardPromptBar } from '@/features/session-canvas/SessionCardLive'
import { AttentionMenuPanel } from '@/features/session-switcher/AttentionPopover'
import { useChatTail } from '@/features/sessions/chat/useChatTail'
import { handoffWakeSummary } from '@/features/sessions/chat/HandoffUpdateCard'
import { parseHandoffWakeEnvelope } from '../../../shared/handoff-wake-envelope'
import { useLiveSessionCore } from '@/store/live-session-selectors'
import type { ChatMessage } from '../../../shared/types/chat'
import type { SessionGraphNode } from '../../../shared/types/session-graph'
import { stripUnsafeDisplay } from '../../../shared/tui/permission-request'
import { sinceText } from './room-labels'
import { nodeTitle } from './room-model'
import { HOSTED_FOCUS } from './room-ui'

export type TileLiveState = 'live' | 'paused'

const ECHO_MS = 10_000
const TEXT_MAX = 280

interface Props {
  node: SessionGraphNode
  index: number
  featureTitle: string | null
  ownNeed: number // itens do needYou que são da própria mãe
  kidsNeed: number // itens do needYou das filhas
  ownMenuWhy: string | null // whyNow do session_menu dela (o comando completo vai no title)
  live: boolean
  pinned: boolean
  now: number
  onOpen: (node: SessionGraphNode) => void
  onPin: (node: SessionGraphNode) => void
}

function clip(text: string): string {
  const t = stripUnsafeDisplay(text).trim()
  return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX)}…` : t
}

type Author = 'você' | 'filhas' | 'mãe' | null

// Linha de ferramenta não tem autor: não mostra nem conta para a troca.
function authorOf(m: ChatMessage): Author {
  if (m.kind === 'user') return parseHandoffWakeEnvelope(m.text) ? 'filhas' : 'você'
  if (m.kind === 'assistant') return 'mãe'
  return null
}

// "você:" e "filhas:" aparecem quando o autor muda. A mãe não leva nome: o título
// do tile já diz de quem é o tile.
function authorShown(msgs: ChatMessage[]): boolean[] {
  let prev: Author = null
  return msgs.map((m) => {
    const a = authorOf(m)
    if (a == null) return false
    const changed = a !== prev
    prev = a
    return a !== 'mãe' && changed
  })
}

export function TailLine({ m, showAuthor = true }: { m: ChatMessage; showAuthor?: boolean }) {
  if (m.kind === 'user') {
    const wake = parseHandoffWakeEnvelope(m.text)
    if (wake)
      return (
        <div className="text-label text-[var(--color-text-dim)]" data-testid="tile-handoff-update">
          {showAuthor && 'filhas: '}
          {clip(handoffWakeSummary(wake))}
        </div>
      )
    return (
      <div className="text-label text-[var(--color-text-dim)]">
        {showAuthor && 'você: '}
        {clip(m.text)}
      </div>
    )
  }
  if (m.kind === 'assistant') return <div className="text-label">{clip(m.text)}</div>
  if (m.kind === 'tool_use' || m.kind === 'subagent')
    return (
      <div className="font-mono text-caption text-[var(--color-text-dim)]">⎿ {clip(m.name)}</div>
    )
  return null
}

const SHOWN: ReadonlySet<ChatMessage['kind']> = new Set([
  'user',
  'assistant',
  'tool_use',
  'subagent',
])

// Um tile do nível "Todas as mães": DOM puro, sem Terminal nem xterm. A cauda vem
// do chat:watch-tail (só com `live`), o envio do CardPromptBar (sessions:send-prompt)
// e a aprovação do AttentionMenuPanel (sessions:attention-respond com fingerprint).
export const MotherTile = memo(function MotherTile({
  node,
  index,
  featureTitle,
  ownNeed,
  kidsNeed,
  ownMenuWhy,
  live,
  pinned,
  now,
  onOpen,
  onPin,
}: Props) {
  // Só o core: o stream reescreve lastText/lastActivityAt a cada tick e o tile
  // não lê nenhum dos dois daqui (o tail vem do chat, o "parada há" do grafo).
  const core = useLiveSessionCore(node.sessionId)
  const liveInfo = core?.status === 'ended' ? undefined : core
  const { messages } = useChatTail(node.sessionId, live, node.ccSessionId ?? null)
  const [echo, setEcho] = useState<{ text: string; at: number } | null>(null)
  const [earlierOpen, setEarlierOpen] = useState(false)
  const title = nodeTitle(node)
  const repo = node.repoLabel ? stripUnsafeDisplay(node.repoLabel) : ''
  const feature = featureTitle ? stripUnsafeDisplay(featureTitle) : 'Sem feature'
  const need = ownNeed + kidsNeed
  const status =
    need > 0
      ? { text: 'esperando você', cls: 'font-semibold' }
      : node.status === 'working'
        ? { text: 'trabalhando', cls: '' }
        : {
            text:
              node.lastActivityAt != null
                ? `parada ${sinceText(node.lastActivityAt, now)}`
                : 'parada',
            cls: '',
          }
  const menuItem =
    ownMenuWhy != null && liveInfo
      ? peekAttentionItem({ ...liveInfo, lastActivityAt: node.lastActivityAt }, null)
      : null
  const tail = messages.filter((m) => SHOWN.has(m.kind)).slice(-5)
  // Só a última fica à vista; as anteriores esperam num disclosure fechado.
  const earlier = tail.slice(0, -1)
  const last = tail.at(-1)
  // As anteriores já saem como ficam com o disclosure aberto (tudo à vista).
  const shown = authorShown(tail)
  // Fechado, só a última está à vista: ela diz quem é.
  const lastShowsAuthor = (shown.at(-1) ?? false) || !earlierOpen
  const echoReached =
    echo != null && tail.some((m) => m.kind === 'user' && m.text.trim() === echo.text)

  useEffect(() => {
    if (!echo) return
    if (echoReached) {
      setEcho(null)
      return
    }
    const t = window.setTimeout(() => setEcho(null), Math.max(0, echo.at + ECHO_MS - Date.now()))
    return () => window.clearTimeout(t)
  }, [echo, echoReached])

  const onTileKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target === e.currentTarget && e.key === 'Enter') {
      e.preventDefault()
      onOpen(node)
    }
  }
  // O eco otimista lê o texto antes do CardPromptBar limpá-lo (ele trata o Enter).
  const onComposerKeyCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      ;(e.currentTarget.closest('[data-tile]') as HTMLElement | null)?.focus()
      return
    }
    if (e.key !== 'Enter' || e.shiftKey || !(e.target instanceof HTMLTextAreaElement)) return
    const text = e.target.value.trim()
    if (text) setEcho({ text, at: Date.now() })
  }

  return (
    <article
      data-tile={node.sessionId}
      data-tile-index={index}
      data-live={live ? 'live' : 'paused'}
      data-testid="mother-tile"
      tabIndex={0}
      role="listitem"
      aria-label={`${title}, ${feature}, ${status.text}. Enter abre a sala.`}
      onKeyDown={onTileKey}
      className={`focus-ring relative flex min-h-[250px] min-w-0 flex-col rounded-card border bg-[var(--color-surface)] transition ${
        need > 0
          ? 'border-[var(--color-border)] border-t-[3px] border-t-[var(--color-text-dim)]'
          : 'border-[var(--color-border)] hover:border-[var(--color-accent)]'
      }`}
    >
      <header className="flex items-start gap-g2 border-b border-[var(--color-border)] px-g2 pb-g1 pt-g2">
        {index < 9 && (
          <kbd
            title={`Tecla ${index + 1} foca este tile`}
            className="mt-g0h rounded-control border border-[var(--color-border)] px-g1 font-mono text-caption text-[var(--color-text-dim)]"
          >
            {index + 1}
          </kbd>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-g1">
            <Icon as={Crown} size={12} className="shrink-0 text-[var(--color-accent)]" />
            <span
              className="min-w-0 truncate text-caption text-text-dim"
              data-testid="mother-tile-title"
            >
              {title}
            </span>
          </div>
          <div
            data-testid="mother-tile-status"
            className={`truncate text-caption text-text-dim ${status.cls}`}
          >
            {status.text}
          </div>
          <div
            className="truncate text-caption text-[var(--color-text-dim)]"
            title={`${feature}${repo ? ` · ${repo}` : ''}`}
          >
            {feature}
            {repo && <span className="font-mono text-caption"> · {repo}</span>}
          </div>
        </div>
        <IconButton
          size="sm"
          variant="secondary"
          label={`${pinned ? 'Desafixar' : 'Fixar'} ${title}`}
          icon={<Icon as={Pin} size={13} />}
          aria-pressed={pinned}
          title={pinned ? 'Desafixar' : 'Fixar: o tile fica no lugar e não reordena'}
          data-testid="mother-tile-pin"
          onClick={() => onPin(node)}
          className={pinned ? 'border-[var(--color-accent)] text-[var(--color-accent)]' : undefined}
        />
        <IconButton
          size="sm"
          variant="secondary"
          label={`Abrir a sala de ${title}`}
          icon={<Icon as={Maximize2} size={13} />}
          title="Abrir a sala da feature (Enter)"
          data-testid="mother-tile-open"
          onClick={() => onOpen(node)}
        />
      </header>
      <div
        data-testid="mother-tile-tail"
        className={`flex max-h-g80 min-h-0 flex-col gap-g1 overflow-y-auto px-g2 py-g2 ${
          live ? '' : 'opacity-60'
        }`}
      >
        {earlier.length > 0 && (
          <details
            data-testid="mother-tile-earlier"
            open={earlierOpen}
            onToggle={(e) => setEarlierOpen(e.currentTarget.open)}
          >
            <summary className="focus-ring w-max cursor-pointer rounded-control text-caption text-text-dim transition-colors duration-(--duration-fast) hover:text-text">
              {earlier.length} {earlier.length === 1 ? 'anterior' : 'anteriores'}
            </summary>
            <div className="mt-g1 flex flex-col gap-g1">
              {earlier.map((m, i) => (
                <div key={i} data-msg>
                  <TailLine m={m} showAuthor={shown[i]} />
                </div>
              ))}
            </div>
          </details>
        )}
        <div aria-live="polite" className="flex flex-col gap-g1">
          {last && (
            <div data-msg>
              <TailLine m={last} showAuthor={lastShowsAuthor} />
            </div>
          )}
          {echo && !echoReached && (
            <div data-msg data-testid="mother-tile-echo" className="text-label text-text-dim">
              você: {clip(echo.text)} <span className="italic">enviando…</span>
            </div>
          )}
        </div>
        {!live && (
          <span className="text-caption text-text-dim" data-testid="mother-tile-paused">
            pausado · fora da tela
          </span>
        )}
      </div>
      {ownMenuWhy != null && (
        <div
          role="group"
          aria-label={`Pedido de ${title}`}
          data-testid="mother-tile-menu"
          title={stripUnsafeDisplay(ownMenuWhy)}
          className={`flex flex-col gap-g1 border-t border-[var(--color-border)] px-g2 py-g2 text-label ${HOSTED_FOCUS}`}
        >
          {menuItem ? (
            <AttentionMenuPanel item={menuItem} />
          ) : (
            <p className="m-0 text-[var(--color-text-dim)]">
              Sem a tela ao vivo desta sessão aqui: abra-a para responder.
            </p>
          )}
          <button
            type="button"
            onClick={() => onOpen(node)}
            aria-label={`Ver contexto de ${title}`}
            className="focus-ring w-max text-caption text-text-dim underline transition-colors duration-(--duration-fast) hover:text-text"
          >
            Ver contexto
          </button>
        </div>
      )}
      <footer className="flex flex-col gap-g1 border-t border-[var(--color-border)] px-g2 py-g2">
        <div className="flex items-center gap-g2 text-caption text-[var(--color-text-dim)]">
          <span data-testid="mother-tile-own">pedidos dela {ownNeed}</span>
          {kidsNeed > 0 ? (
            <button
              type="button"
              data-testid="mother-tile-kids"
              onClick={() => onOpen(node)}
              aria-label={`${kidsNeed} pedidos das filhas de ${title}. Abrir sala`}
              className="focus-ring rounded-control text-text-dim underline transition-colors duration-(--duration-fast) hover:text-text"
            >
              {kidsNeed} {kidsNeed === 1 ? 'pedido' : 'pedidos'} das filhas · Abrir sala
            </button>
          ) : (
            <span data-testid="mother-tile-kids">pedidos das filhas 0</span>
          )}
        </div>
        <div
          data-tile-composer
          role="group"
          aria-label={`Mensagem para ${title}`}
          onKeyDownCapture={onComposerKeyCapture}
        >
          <CardPromptBar node={node} />
        </div>
      </footer>
    </article>
  )
})
