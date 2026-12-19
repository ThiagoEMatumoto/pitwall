import { CheckCheck } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'

interface Props {
  // Resumo "pergunta → resposta" (TuiMenu.context da tela de revisão).
  summary?: string
  // Clique-pra-responder: dígito 1 (Submit answers) ou 2 (Cancel) — validado
  // ao vivo. Ausente = read-only (sessão não está mais 'waiting' nesse menu).
  onDecide?: (decision: 'submit' | 'cancel') => void
  sent?: boolean
}

// Tela final do multi-select/multi-pergunta ("Review your answers") — kind
// próprio no parser (`question_review`), depois de navegar pela barra de
// abas até "Submit". Confirmar aqui é o que de fato envia as respostas
// marcadas nas perguntas anteriores. Cancelar NÃO volta pra edição: no 2.1.318 recusa
// a pergunta inteira (tool_result user-rejected, sonda question-multi-keys2).
export function QuestionReviewCard({ summary, onDecide, sent }: Props) {
  const clickable = onDecide != null && !sent

  return (
    <div className="rounded-control border border-[var(--color-accent)]/40 bg-[var(--color-surface)]/60 text-ui">
      <div className="flex items-center gap-g1 border-b border-[var(--color-border)] px-g3 py-g2">
        <Icon as={CheckCheck} size={14} className="shrink-0 text-[var(--color-accent)]" />
        <span className="font-medium text-[var(--color-text)]">Revise suas respostas</span>
      </div>
      <div className="flex flex-col gap-g2 px-g3 py-g2">
        {summary && (
          <pre className="whitespace-pre-wrap rounded-control border border-[var(--color-border)] bg-[var(--color-bg)]/60 px-g2 py-g1 font-mono text-caption leading-relaxed text-[var(--color-text)]/90">
            {summary}
          </pre>
        )}
        <div className="flex gap-g2">
          <button
            type="button"
            disabled={!clickable}
            onClick={() => onDecide?.('submit')}
            className="rounded-control border border-[var(--color-accent)]/60 bg-[var(--color-accent)]/10 px-g2 py-g1 text-caption font-medium transition hover:bg-[var(--color-accent)]/25 disabled:opacity-40 focus-ring"
          >
            Enviar respostas
          </button>
          <button
            type="button"
            disabled={!clickable}
            onClick={() => onDecide?.('cancel')}
            className="rounded-control border border-[var(--color-border)] px-g2 py-g1 text-caption font-medium transition hover:border-[var(--color-danger)]/40 disabled:opacity-40 focus-ring"
          >
            Recusar responder
          </button>
        </div>
        <div className="text-caption text-[var(--color-text-dim)]">
          {sent
            ? 'Resposta enviada…'
            : 'Enviar manda as respostas marcadas. Recusar encerra a pergunta sem resposta.'}
        </div>
      </div>
    </div>
  )
}
