import { useState } from 'react'
import { AlarmClock, Ban, Eye, X } from 'lucide-react'
import { Button } from '@/components/ui/primitives'
import { useCrewDockStore } from '@/features/handoffs/crew-dock-store'
import { revealChildOnUserMessage } from '@/features/handoffs/reveal-child'
import { handoffsApi } from '@/lib/ipc'
import type { AttentionItem, AttentionItemAction } from '../../../shared/types/attention'
import type { AnswerHandoffRequestInput } from '../../../shared/types/handoff-request'
import { stripUnsafeDisplay } from '../../../shared/tui/permission-request'
import { REQUEST_KIND_LABEL } from './room-labels'
import { QueueMenu } from './QueueMenu'
import type { ContextCommand } from '../command-palette/context-commands'

const SNOOZE_MS = 60 * 60 * 1000

const actionOf = <K extends AttentionItemAction['kind']>(item: AttentionItem, kind: K) =>
  item.actions.find((a): a is Extract<AttentionItemAction, { kind: K }> => a.kind === kind)

// As ações do "…" fecham o menu ao clicar: o "carregando" delas vira este texto.
const MENU_BUSY: Record<string, string> = {
  reject: 'Rejeitando…',
  snooze: 'Adiando…',
  dismiss: 'Dispensando…',
}

const TEXTAREA =
  'focus-ring w-full resize-y rounded-control border border-[var(--color-border)] bg-[var(--color-bg)] px-g2 py-g2 text-ui text-[var(--color-text)] placeholder:text-[var(--color-text-dim)]'

// Pedido tipado (protótipo C, estado "Normal"): opções como radios, custo do erro e
// resposta inline por requestId. Um matiz só dentro do cartão: a recomendada se diz
// em texto e a escolhida em tinta neutra. O item só some quando attention:changed
// chegar sem ele (sem remoção otimista, como os outros bodies).
export function RequestBody({ item, who }: { item: AttentionItem; who: string }) {
  const req = item.request
  const [picked, setPicked] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!req) return null

  const answer = actionOf(item, 'answer_request')
  const dismiss = actionOf(item, 'triage_dismiss')
  const snooze = actionOf(item, 'triage_snooze')
  const hasOptions = req.options.length > 0
  const humanAction = !hasOptions && req.kind === 'human_action'
  const note = text.trim() ? text.trim() : undefined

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
  const send = (name: string, input: Omit<AnswerHandoffRequestInput, 'requestId'>) =>
    answer &&
    void run(name, async () => {
      // Pela Room a aba da filha nasce em segundo plano: quem responde continua na fila.
      await revealChildOnUserMessage(item.sessionId, { focus: false })
      await handoffsApi.answerRequest({ requestId: req.requestId, ...input })
    })

  const commands: ContextCommand[] = []
  if (answer) {
    commands.push({
      icon: Ban,
      label: 'Rejeitar',
      danger: true,
      run: () => send('reject', { reject: true, text: note }),
    })
  }
  if (snooze) {
    commands.push({
      icon: AlarmClock,
      label: 'Adiar 1 h',
      run: () => void run('snooze', () => handoffsApi.snoozeAttention({
        dedupKey: snooze.dedupKey,
        requestId: snooze.requestId,
        until: Date.now() + SNOOZE_MS,
      })),
    })
  }
  if (item.handoffId) {
    commands.push({ icon: Eye, label: 'Peek', run: () => useCrewDockStore.getState().openPeek(item.handoffId!) })
  }
  if (dismiss) {
    commands.push({
      icon: X,
      label: 'Dispensar',
      run: () => void run('dismiss', () => handoffsApi.dismissAttention({
        dedupKey: dismiss.dedupKey,
        requestId: dismiss.requestId,
      })),
    })
  }

  const primary = hasOptions
    ? {
        label: picked ? `Responder ${picked}` : 'Escolha uma opção',
        disabled: !picked,
        onClick: () => send('answer', { choice: picked!, text: note }),
      }
    : {
        label: 'Responder',
        disabled: !note,
        onClick: () => send('answer', { text: note }),
      }

  return (
    <>
      <div className="flex flex-wrap items-center gap-g1 text-caption">
        <span
          data-src="handoff_requests.kind"
          className="rounded-full border border-[var(--color-border)] px-g2 py-px font-medium text-[var(--color-text)]"
        >
          {REQUEST_KIND_LABEL[req.kind]}
        </span>
        {req.escalated && (
          <span
            data-src="handoff_requests.escalated_by"
            className="rounded-full border border-[var(--color-border)] px-g2 py-px text-[var(--color-text-dim)]"
          >
            escalado pela mãe
          </span>
        )}
      </div>
      <div data-src="handoff_requests.question" className="whitespace-pre-wrap text-body text-text">
        {stripUnsafeDisplay(req.question)}
      </div>
      {hasOptions ? (
        <div
          role="radiogroup"
          aria-label="Opções"
          data-src="handoff_requests.options_json/recommendation"
          className="grid gap-g1"
        >
          {req.options.map((o) => {
            const checked = picked === o.key
            const recommended = req.recommendation === o.key
            return (
              <button
                key={o.key}
                type="button"
                role="radio"
                aria-checked={checked}
                onClick={() => setPicked(o.key)}
                className={`focus-ring grid grid-cols-[22px_1fr] items-start gap-g2 rounded-control border px-g2 py-g2 text-left transition-colors duration-(--duration-fast) ${
                  checked
                    ? 'border-[var(--color-text)] bg-fill-active'
                    : 'border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-fill-hover active:bg-fill-active'
                }`}
              >
                <span
                  className={`rounded-control border text-center font-mono text-caption ${
                    checked
                      ? 'border-[var(--color-text)] text-[var(--color-text)]'
                      : 'border-[var(--color-border)] text-[var(--color-text-dim)]'
                  }`}
                >
                  {o.key}
                </span>
                <span>
                  <span className="text-ui">{stripUnsafeDisplay(o.label)}</span>
                  {recommended && (
                    <span className="ml-g1 text-caption text-text-dim">recomendada</span>
                  )}
                  {o.detail && (
                    <span className="mt-g0h block text-label text-[var(--color-text-dim)]">
                      {stripUnsafeDisplay(o.detail)}
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        req.recommendation && (
          <p
            data-src="handoff_requests.recommendation"
            className="m-0 border-l-2 border-hairline py-g0h pl-g2 text-label text-[var(--color-text)]"
          >
            <b className="font-semibold text-text">Recomendação:</b>{' '}
            {stripUnsafeDisplay(req.recommendation)}
          </p>
        )
      )}
      {req.costOfError && (
        <div
          data-src="handoff_requests.cost_of_error"
          className="border-l-2 border-hairline py-g0h pl-g2 text-label text-[var(--color-text-dim)]"
        >
          <b className="font-semibold text-text">Custo do erro:</b>{' '}
          {stripUnsafeDisplay(req.costOfError)}
        </div>
      )}
      <textarea
        aria-label={hasOptions || humanAction ? 'Comentário' : 'Resposta'}
        placeholder={
          hasOptions || humanAction
            ? 'Comentário opcional para a filha'
            : 'Sua resposta para a filha'
        }
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={hasOptions ? 2 : 3}
        className={TEXTAREA}
      />
      <div className="flex flex-wrap items-center gap-g2">
        {answer &&
          (humanAction ? (
            <>
              <Button
                variant="primary"
                size="sm"
                loading={busy === 'done'}
                onClick={() => send('done', { choice: 'done', text: note })}
              >
                Feito
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={busy === 'blocked'}
                onClick={() => send('blocked', { choice: 'blocked', text: note })}
              >
                Não consigo
              </Button>
            </>
          ) : (
            <Button
              variant={primary.disabled ? 'secondary' : 'primary'}
              size="sm"
              disabled={primary.disabled}
              loading={busy === 'answer'}
              onClick={primary.onClick}
            >
              {busy === 'answer' ? 'Enviando…' : primary.label}
            </Button>
          ))}
        {busy && MENU_BUSY[busy] ? (
          <span role="status" className="text-label text-text-dim">
            {MENU_BUSY[busy]}
          </span>
        ) : (
          error && (
            <span role="status" className="text-label text-danger">
              {error}
            </span>
          )
        )}
        <div className="ml-auto flex items-center gap-g2">
          {req.resolver === 'human_only' && (
            <span data-src="handoff_requests.resolver" className="text-label text-text-dim">
              só você resolve (human_only)
            </span>
          )}
          {commands.length > 0 && (
            <QueueMenu
              id={item.dedupKey}
              who={who}
              testId="room-request-more"
              disabled={!!busy}
              commands={commands}
            />
          )}
        </div>
      </div>
    </>
  )
}
