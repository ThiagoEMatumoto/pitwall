import { useState } from 'react'
import { CheckCircle2, Clock, XCircle } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { MarkdownViewer } from '@/components/ui/MarkdownViewer'
import { Kbd } from '@/components/ui/ShortcutHints'
import { Button } from '@/components/ui/primitives'
import type { PlanIntent } from '../tui-menu-parser'
import type { PlanChoice } from './plan-choices'
import { Chevron } from './chat-row-ui'
import { DecisionActions, DecisionCard } from './DecisionCard'
import { useChatFallback } from './useChatFallback'

export type PlanDecision = Exclude<PlanIntent, 'feedback'> | 'feedback' | 'reject'

interface Props {
  plan: string
  // undefined = aguardando aprovação; true = aprovado; false = rejeitado/feedback.
  decision?: boolean
  // Clique-pra-decidir: presente = o ChatView liberou (card é o momento pendente +
  // sessão 'waiting'). O handler de lá re-checa os guards no clique.
  onDecide?: (d: PlanDecision, feedback?: string) => void
  // Decisão já clicada, aguardando a decision real chegar no JSONL (forId).
  sent?: boolean
  // Uma por opção real do diálogo (planChoices). Vazio + sem feedback = nada a clicar.
  choices?: PlanChoice[]
  // O diálogo tem o campo "Tell Claude what to change".
  canFeedback?: boolean
  notice?: string | null
}

// Planos longos começam colapsados pra não tomar a conversa inteira.
const COLLAPSE_THRESHOLD = 1200

function FeedbackField({
  disabled,
  onSend,
}: {
  disabled: boolean
  onSend: (text: string) => void
}) {
  const [text, setText] = useState('')
  const canSend = !disabled && text.trim() !== ''
  return (
    <div className="flex items-end gap-g2 rounded-card border border-[var(--color-border)] bg-[var(--color-bg)] px-g2 py-g1">
      <textarea
        rows={2}
        value={text}
        disabled={disabled}
        maxLength={4000}
        data-testid="plan-feedback"
        aria-label="Pedir mudanças no plano"
        placeholder="Pedir mudanças: o que o Claude deve mudar no plano?"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey) return
          e.preventDefault()
          if (canSend) onSend(text)
        }}
        className="min-w-0 flex-1 resize-none bg-transparent text-ui text-[var(--color-text)] outline-none placeholder:text-[var(--color-text-dim)] focus-ring"
      />
      <Button
        variant="secondary"
        size="sm"
        disabled={!canSend}
        data-testid="plan-feedback-send"
        onClick={() => onSend(text)}
      >
        Pedir mudanças
      </Button>
    </div>
  )
}

// Render dedicado de um ExitPlanMode (substitui o tool card genérico). Mostra o
// plano em markdown (colapsável) + o estado de aprovação derivado do tool_result.
// Pendente e com o diálogo vivo, mostra uma ação por opção real da TUI, o campo de
// mudanças e o descarte (Esc); a decision real do JSONL substitui o estado otimista.
export function PlanCard({
  plan,
  decision,
  onDecide,
  sent,
  choices = [],
  canFeedback = false,
  notice,
}: Props) {
  const pending = decision === undefined
  const [open, setOpen] = useState(pending && plan.length <= COLLAPSE_THRESHOLD)
  const [armed, setArmed] = useState<PlanChoice['intent'] | null>(null)
  const live = onDecide != null || sent === true
  const disabled = sent === true || onDecide == null
  const noOptions = pending && onDecide != null && choices.length === 0 && !canFeedback
  useChatFallback(noOptions ? 'plan' : null, 'no-options')

  const status =
    decision === true
      ? { icon: CheckCircle2, label: 'Aprovado', cls: 'text-[var(--color-success)]' }
      : decision === false
        ? { icon: XCircle, label: 'Rejeitado', cls: 'text-[var(--color-danger)]' }
        : { icon: Clock, label: 'Aguardando decisão', cls: 'text-[var(--color-text-dim)]' }

  // Decidido, o plano recolhe numa linha, como a permissão enviada: o estado à
  // vista e o texto só para quem abrir.
  if (!pending) {
    return (
      <DecisionCard pending={false} radius="card" className="w-full text-ui">
        <button
          type="button"
          data-testid="plan-decided"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full min-w-0 flex-wrap items-center gap-x-g2 gap-y-g0h rounded-card px-g3 @xs/decision:px-g4 py-g2 text-left [overflow-wrap:normal] transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] focus-ring"
        >
          <Chevron open={open} />
          <span className="font-semibold text-[var(--color-text)]">Plano</span>
          <span className={`flex items-center gap-g1 text-caption ${status.cls}`}>
            <Icon as={status.icon} size={12} className="hidden @xs/decision:block" />
            {status.label}
          </span>
        </button>
        {open && (
          <div className="border-t border-[var(--color-hairline)] px-g3 @xs/decision:px-g4 py-g3">
            <MarkdownViewer content={plan} />
          </div>
        )}
      </DecisionCard>
    )
  }

  return (
    // Card de decisão: a borda de "sua vez" enquanto pende é o único sinal de
    // espera (sem pulso nem régua animada); decidido, volta ao card comum.
    <DecisionCard pending={pending} className="w-full text-ui">
      <div className="flex flex-wrap items-center justify-between gap-x-g3 gap-y-g1 border-b border-[var(--color-hairline)] px-g3 @xs/decision:px-g4 py-g2">
        <span className="font-semibold text-[var(--color-text)]">Plano pronto — sua decisão</span>
        <span className={`flex shrink-0 items-center gap-g1 text-caption ${status.cls}`}>
          <Icon as={status.icon} size={12} />
          {status.label}
        </span>
      </div>
      {open ? (
        <div className="px-g3 @xs/decision:px-g4 py-g3">
          <MarkdownViewer content={plan} />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full px-g3 @xs/decision:px-g4 py-g2 text-left text-caption text-[var(--color-text-dim)] focus-ring"
        >
          Plano longo — clique para expandir.
        </button>
      )}
      {pending && live && (
        <div className="flex flex-col gap-g2 border-t border-[var(--color-hairline)] px-g3 @xs/decision:px-g4 py-g3">
          <DecisionActions>
            {choices.map((c) => (
              <Button
                key={c.intent}
                variant={c.tone === 'danger' ? 'destructive' : c.tone}
                size="sm"
                disabled={disabled}
                title={c.optionLabel}
                data-testid={`plan-choice-${c.intent}`}
                data-highlighted={c.highlighted || undefined}
                onClick={() => {
                  if (c.confirm && armed !== c.intent) return setArmed(c.intent)
                  setArmed(null)
                  onDecide?.(c.intent)
                }}
              >
                {armed === c.intent ? 'Confirmar bypass: sem mais prompts nesta sessão' : c.label}
                {c.highlighted && (
                  <span className="rounded-full border border-current/40 px-g1 text-caption font-normal opacity-80">
                    destaque no terminal
                  </span>
                )}
              </Button>
            ))}
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-testid="plan-choice-reject"
              title="Esc: rejeita o plano sem mandar mudanças"
              onClick={() => onDecide?.('reject')}
            >
              Descartar
            </Button>
          </DecisionActions>
          {canFeedback && (
            <FeedbackField disabled={disabled} onSend={(t) => onDecide?.('feedback', t)} />
          )}
          {noOptions && (
            <p className="text-caption text-[var(--color-text-dim)]">
              Nenhuma opção de aprovação reconhecida neste diálogo.
            </p>
          )}
          <span
            data-testid="plan-shortcuts"
            className="inline-flex items-center gap-g1 text-caption text-[var(--color-text-dim)]"
          >
            {sent ? (
              'Decisão enviada…'
            ) : (
              <>
                <Kbd>esc</Kbd> no compositor vazio descarta
              </>
            )}
          </span>
          {notice && (
            <p
              role="alert"
              data-testid="plan-notice"
              className="text-caption text-[var(--color-warning)]"
            >
              {notice}
            </p>
          )}
        </div>
      )}
    </DecisionCard>
  )
}
