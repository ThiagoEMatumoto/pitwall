import { forwardRef, useState } from 'react'
import { Eye, Power, SquareTerminal, X } from 'lucide-react'
import { Button, Surface } from '@/components/ui/primitives'
import { AttentionMenuPanel } from '@/features/session-switcher/AttentionPopover'
import { peekAttentionItem } from '@/features/handoffs/peek-attention'
import { useCrewDockStore } from '@/features/handoffs/crew-dock-store'
import { endSessionAsked } from '@/features/handoffs/end-child'
import { revealChildOnUserMessage } from '@/features/handoffs/reveal-child'
import { openSessionByCc } from '@/features/sessions/open-session'
import { handoffsApi } from '@/lib/ipc'
import { useHandoffsStore } from '@/store/handoffsStore'
import type {
  AttentionItem,
  AttentionItemAction,
  ProducedAttentionKind,
} from '../../../shared/types/attention'
import type { Handoff, LiveSessionInfo } from '../../../shared/types/ipc'
import { ITEM_TITLE, KIND_LABEL, sinceText } from './room-labels'
import type { RoomQueueRow } from './room-model'
import { HOSTED_FOCUS } from './room-ui'
import { QueueMenu } from './QueueMenu'
import type { ContextCommand } from '../command-palette/context-commands'
import { RequestBody } from './RequestBody'
import { stripUnsafeDisplay } from '../../../shared/tui/permission-request'

// A atenção na Room tem um matiz só: o do mais bloqueante. O resto fica apagado.
const sevColor = (item: AttentionItem) =>
  item.severity === 'blocking' ? 'var(--color-flag-attention-fill)' : 'var(--color-text-dim)'

const has = (item: AttentionItem, kind: AttentionItemAction['kind']) =>
  item.actions.some((a) => a.kind === kind)

const kindLabel = (item: AttentionItem) => KIND_LABEL[item.kind as ProducedAttentionKind]

export interface QueueSubject {
  who: string
  repo: string
  handoff: Handoff | null
  live: LiveSessionInfo | null
}

// Barra lateral da severidade (protótipo C): acesa só no que bloqueia. Só nas
// linhas fechadas; no item aberto a severidade vai no ponto do cabeçalho.
function SevBar({ item }: { item: AttentionItem }) {
  return (
    <span
      aria-hidden
      className="absolute bottom-g2 left-0 top-g2 w-g1 rounded-r-control"
      style={{ background: sevColor(item) }}
    />
  )
}

// Linha fechada: plana, recua diante do item aberto. A SevBar é a única cor dela.
export function CollapsedItem({
  row,
  subject,
  now,
  onOpen,
}: {
  row: RoomQueueRow
  subject: QueueSubject
  now: number
  onOpen: () => void
}) {
  const item = row.head
  return (
    <li data-testid="room-queue-row" data-kind={item.kind} className="relative">
      <SevBar item={item} />
      <button
        type="button"
        aria-expanded={false}
        onClick={onOpen}
        className="focus-ring flex w-full items-center gap-g2 rounded-card py-g2 pl-g4 pr-g3 text-left transition-colors duration-(--duration-fast) hover:bg-fill-hover active:bg-fill-active"
      >
        <span className="shrink-0 text-caption text-text-dim">{kindLabel(item)}</span>
        <span className="min-w-0 flex-1 truncate text-ui font-semibold">
          {ITEM_TITLE[item.kind as ProducedAttentionKind](subject.who)}
          {subject.repo && <span className="ml-g1 font-normal text-text-dim">{subject.repo}</span>}
        </span>
        {item.createdAt != null && (
          <span className="shrink-0 text-label numeric-tabular text-text-dim">
            {sinceText(item.createdAt, now)}
          </span>
        )}
        <span aria-hidden className="text-label text-text-dim">
          ›
        </span>
      </button>
    </li>
  )
}

interface OpenProps {
  row: RoomQueueRow
  subject: QueueSubject
  now: number
  hasNext: boolean
  onNext: () => void
}

// O item aberto é o primário da tela (o cartão "Sua vez"): quem, por que agora, o
// corpo do kind e as ações que a projeção deu. A Room não decide o que é possível:
// sem a AttentionItemAction, sem botão.
export const OpenItem = forwardRef<HTMLDivElement, OpenProps>(function OpenItem(
  { row, subject, now, hasNext, onNext },
  headRef,
) {
  const item = row.head
  const headId = `room-item-${item.dedupKey}`
  // No pedido o whyNow repete a pergunta do corpo: ele desce para o "Por que está aqui?".
  const whyInDetails = item.kind === 'request'
  const whyNow = stripUnsafeDisplay(item.whyNow)
  return (
    <li
      data-testid="room-queue-row"
      data-kind={item.kind}
      className="animate-sheet-in motion-reduce:animate-none"
    >
      <Surface
        material="elevated"
        elevation={2}
        radius="panel"
        data-testid="room-queue-open"
        aria-labelledby={headId}
        role="group"
        className="flex flex-col gap-g3 p-g5"
        style={{ borderColor: 'var(--color-flag-attention-fill)' }}
      >
        <div
          ref={headRef}
          tabIndex={-1}
          id={headId}
          className="focus-ring flex items-center gap-g2 rounded-control"
        >
          <span
            aria-hidden
            className="size-g2 shrink-0 rounded-full"
            style={{ background: sevColor(item) }}
          />
          <span className="shrink-0 text-caption font-semibold text-text">{kindLabel(item)}</span>
          <span className="min-w-0 truncate text-label text-text-dim">
            {subject.who}
            {subject.repo && (
              <>
                {' · '}
                <span className="font-mono">{subject.repo}</span>
              </>
            )}
          </span>
          {item.createdAt != null && (
            <span
              data-src={item.kind === 'request' ? 'handoff_requests.created_at' : undefined}
              className="ml-auto shrink-0 whitespace-nowrap text-label numeric-tabular text-text-dim"
            >
              {sinceText(item.createdAt, now)}
            </span>
          )}
          {hasNext && (
            <button
              type="button"
              onClick={onNext}
              title="Próximo item (J)"
              className={`${item.createdAt == null ? 'ml-auto' : ''} focus-ring shrink-0 whitespace-nowrap rounded-control px-g1 text-label text-text-dim transition-colors duration-(--duration-fast) hover:text-text`}
            >
              próximo ›
            </button>
          )}
        </div>
        <div className="flex flex-col gap-g1">
          <h3 className="m-0 text-headline text-text">
            {ITEM_TITLE[item.kind as ProducedAttentionKind](subject.who)}
          </h3>
          {!whyInDetails && <p className="m-0 text-ui text-text-dim">{whyNow}</p>}
        </div>
        <div className="flex flex-col gap-g2">
          <ItemBody item={item} subject={subject} />
        </div>
        {row.also.length > 0 && (
          <p className="m-0 text-label text-text-dim">
            também: {row.also.map(kindLabel).join(', ')}
          </p>
        )}
        <details className="text-caption text-text-dim">
          <summary className="focus-ring w-max cursor-pointer rounded-control transition-colors duration-(--duration-fast) hover:text-text">
            Por que está aqui?
          </summary>
          {whyInDetails && <p className="mb-0 mt-g1 text-text">{whyNow}</p>}
          <dl className="mb-0 mt-g1 grid grid-cols-[auto_1fr] gap-x-g2 gap-y-g1">
            <dt>Entrou</dt>
            <dd className="m-0 text-text">{item.entryRule}</dd>
            <dt>Sai quando</dt>
            <dd className="m-0 text-text">{item.exitRule}</dd>
          </dl>
        </details>
      </Surface>
    </li>
  )
})

function ItemBody({ item, subject }: { item: AttentionItem; subject: QueueSubject }) {
  // Remonta ao trocar de item: o rascunho e o "Enviando…" são do item, não da fila.
  switch (item.kind) {
    case 'child_question':
      return <QuestionBody key={item.dedupKey} item={item} subject={subject} />
    case 'session_menu':
      return <MenuBody key={item.dedupKey} item={item} subject={subject} />
    case 'request':
      return <RequestBody key={item.dedupKey} item={item} who={subject.who} />
    default:
      return <ActionsBody key={item.dedupKey} item={item} subject={subject} />
  }
}

// Ação com "carregando" e erro visível; o item só sai quando attention:changed
// chegar sem ele (sem remoção otimista).
function useAction() {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const run = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }
  return { busy, error, run }
}

type Action = ReturnType<typeof useAction>

// O Dispensar mora no "…": o "carregando" dele aparece aqui, já que o menu fecha.
function Feedback({ busy, error }: { busy: string | null; error: string | null }) {
  if (busy === 'dismiss')
    return (
      <span role="status" className="text-label text-text-dim">
        Dispensando…
      </span>
    )
  if (!error) return null
  return (
    <span role="status" className="text-label text-danger">
      {error}
    </span>
  )
}

function openTerminal(item: AttentionItem, subject: QueueSubject) {
  if (item.handoffId) useCrewDockStore.getState().openPeek(item.handoffId, 'terminal')
  else if (subject.live?.ccSessionId) openSessionByCc(subject.live.ccSessionId)
}

type MoreAction = 'peek' | 'terminal' | 'dismiss' | 'end'

// As ações secundárias do corpo, no "…". Cada corpo oferece as mesmas de antes
// (`offer`); a projeção decide quais existem. Nenhuma → sem trigger.
function ItemMore({
  item,
  subject,
  offer,
  action,
}: {
  item: AttentionItem
  subject: QueueSubject
  offer: readonly MoreAction[]
  action?: Action
}) {
  const available: Record<MoreAction, boolean> = {
    peek: !!item.handoffId,
    terminal: has(item, 'open_session'),
    dismiss: !!action && has(item, 'dismiss') && !!item.handoffId,
    end: has(item, 'kill_session') && !!item.sessionId,
  }
  const shown = new Set(offer.filter((a) => available[a]))
  if (shown.size === 0) return null
  const commands: ContextCommand[] = []
  if (shown.has('peek')) {
    commands.push({ icon: Eye, label: 'Peek', run: () => useCrewDockStore.getState().openPeek(item.handoffId!) })
  }
  if (shown.has('terminal')) {
    commands.push({ icon: SquareTerminal, label: 'Abrir terminal', run: () => openTerminal(item, subject) })
  }
  if (shown.has('dismiss') && action) {
    commands.push({
      icon: X,
      label: 'Dispensar',
      run: () => void action.run('dismiss', () => useHandoffsStore.getState().dismiss(item.handoffId!)),
    })
  }
  if (shown.has('end')) {
    commands.push({
      icon: Power,
      label: 'Encerrar sessão',
      danger: true,
      run: () => endSessionAsked(item.sessionId!),
    })
  }
  return (
    <div className="ml-auto flex">
      <QueueMenu
        id={item.dedupKey}
        who={subject.who}
        testId="room-item-more"
        disabled={!!action?.busy}
        commands={commands}
      />
    </div>
  )
}

function QuestionBody({ item, subject }: { item: AttentionItem; subject: QueueSubject }) {
  const handoff = subject.handoff
  const [text, setText] = useState('')
  const action = useAction()
  const { busy, error, run } = action
  const question = handoff?.pendingQuestion
  const canSend = has(item, 'send_message') && !!handoff && text.trim().length > 0
  return (
    <>
      {question && (
        <div className="whitespace-pre-wrap rounded-card border border-hairline bg-[var(--color-bg)] p-g2 font-mono text-label">
          {stripUnsafeDisplay(question)}
        </div>
      )}
      <textarea
        aria-label="Resposta"
        placeholder="Sua resposta para a filha"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        className="focus-ring w-full resize-y rounded-control border border-[var(--color-border)] bg-[var(--color-bg)] p-g2 text-ui text-text placeholder:text-text-dim"
      />
      <div className="flex flex-wrap items-center gap-g2">
        {has(item, 'send_message') && (
          <Button
            variant="primary"
            size="sm"
            disabled={!canSend}
            loading={busy === 'reply'}
            onClick={() =>
              void run('reply', async () => {
                // Pela Room a aba da filha nasce em segundo plano: quem responde
                // continua na fila.
                await revealChildOnUserMessage(item.sessionId, { focus: false })
                await handoffsApi.sendMessage({ id: item.handoffId!, text: text.trim() })
              })
            }
          >
            {busy === 'reply' ? 'Enviando…' : 'Responder e retomar'}
          </Button>
        )}
        <Feedback busy={busy} error={error} />
        <ItemMore item={item} subject={subject} offer={['peek', 'dismiss']} action={action} />
      </div>
    </>
  )
}

function MenuBody({ item, subject }: { item: AttentionItem; subject: QueueSubject }) {
  const panelItem = peekAttentionItem(subject.live, subject.handoff)
  return (
    <>
      <div className={`flex flex-col gap-g1 text-label ${HOSTED_FOCUS}`}>
        {panelItem ? (
          <AttentionMenuPanel item={panelItem} />
        ) : (
          <p className="m-0 text-text-dim">
            Sem a tela ao vivo desta sessão aqui: abra-a para responder.
          </p>
        )}
      </div>
      {has(item, 'open_session') && (
        <div className="flex flex-wrap items-center gap-g2">
          <ItemMore item={item} subject={subject} offer={['terminal']} />
        </div>
      )}
    </>
  )
}

function ActionsBody({ item, subject }: { item: AttentionItem; subject: QueueSubject }) {
  const action = useAction()
  const { busy, error, run } = action
  return (
    <div className="flex flex-wrap items-center gap-g2">
      {has(item, 'reopen_child') && (
        <Button
          variant="primary"
          size="sm"
          loading={busy === 'resume'}
          onClick={() => void run('resume', () => handoffsApi.resume(item.handoffId!))}
        >
          {busy === 'resume' ? 'Retomando…' : 'Retomar'}
        </Button>
      )}
      <Feedback busy={busy} error={error} />
      <ItemMore
        item={item}
        subject={subject}
        offer={['peek', 'terminal', 'dismiss', 'end']}
        action={action}
      />
    </div>
  )
}
