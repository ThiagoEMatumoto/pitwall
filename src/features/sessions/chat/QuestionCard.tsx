import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  MessageCircleQuestion,
  MessagesSquare,
  Square,
  SquareCheck,
} from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { Button } from '@/components/ui/primitives'
import type { ChatQuestion } from '../../../../shared/types/ipc'
import { questionPositionLabel } from '../tui-menu-parser'
import { DecisionCard } from './DecisionCard'

interface Props {
  questions: ChatQuestion[]
  // Mapa pergunta→opção(ões) escolhida(s); ausente = ainda não respondido. Em
  // multiSelect o valor vem como "Opção A, Opção B" (labels juntos por ", ").
  answers?: Record<string, string>
  // Clique-pra-responder single-select (com ou sem preview — quem decide a
  // sequência de teclas certa é o ChatView via buildSelectKeys). Presente =
  // liberado (card é o momento pendente + sessão 'waiting').
  onRespond?: (optionIndex: number, label: string) => void
  // Clique num checkbox de multi-select: dígito faz TOGGLE, nunca submete —
  // submeter de fato é só na tela de revisão (QuestionReviewCard).
  onToggle?: (optionIndex: number, label: string) => void
  // Envio do campo "Other" (texto livre). Single-select: é a resposta. Multi-select: só
  // marca a opção com o texto (o envio continua no "Enviar respostas").
  onOtherSubmit?: (optionIndex: number, text: string) => void
  // Sentinela "Chat about this": recusa a pergunta pra conversar; o usuário escreve
  // depois pelo composer.
  onChat?: () => void
  // Label da opção clicada, enquanto a resposta real não chega no JSONL (forId).
  sentLabel?: string
  // Barra de abas (multi-pergunta/multi-select) — a pergunta atual já vem em
  // `questions[0]`; os botões só navegam (nunca submetem).
  tabs?: { label: string; done: boolean }[]
  onTabNav?: (direction: 'next' | 'prev') => void
  // Multi-select PURO (Bug 3): botão dedicado que sai da tela de checkboxes —
  // navegar as abas sozinho nunca chega na revisão, precisa de Enter separado
  // (ver buildMultiSelectSubmitKeys). Ausente/sem tabs = sem botão.
  onSubmitMulti?: () => void
}

// Uma opção foi escolhida se bate exata (single) ou aparece na lista juntada
// (multiSelect). includes como rede de segurança pra separadores fora do padrão.
function isSelected(answer: string | undefined, label: string): boolean {
  if (answer == null) return false
  return answer === label || answer.split(', ').includes(label) || answer.includes(label)
}

// Campo inline pra "Other" (texto livre): dígito já selecionou a linha (o
// clique inicial), o texto aqui vira a resposta digitada. Enter vazio NUNCA
// envia — na TUI real isso é lido como "declinou responder".
function OtherField({
  onSubmit,
  disabled,
  multi,
  typed,
}: {
  onSubmit: (text: string) => void
  disabled?: boolean
  multi?: boolean
  // Texto que a tela já mostra no campo do Other (veio do terminal ou deste card: a
  // tela não diz de onde). O campo de lá tem dono, este só mostra.
  typed?: string
}) {
  const [text, setText] = useState('')
  const canSubmit = !disabled && typed == null && text.trim() !== ''
  function submit() {
    if (canSubmit) onSubmit(text)
  }
  if (typed != null) {
    return (
      <div
        data-testid="question-other-typed"
        className="rounded-control border border-[var(--color-border)] px-g2 py-g1 text-caption text-[var(--color-text-dim)]"
      >
        Outra (preenchida): <span className="text-[var(--color-text)]">{typed}</span>
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-g2 rounded-control border border-[var(--color-border)] px-g2 py-g1">
      <input
        type="text"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit()
        }}
        data-testid="question-other-input"
        placeholder={multi ? 'Outra opção…' : 'Digite sua resposta…'}
        className="min-w-0 flex-1 bg-transparent text-ui text-[var(--color-text)] outline-none placeholder:text-[var(--color-text-dim)] focus-ring"
      />
      <button
        type="button"
        onClick={submit}
        disabled={!canSubmit}
        className="shrink-0 rounded-control border border-[var(--color-border)] px-g2 py-g0h text-caption font-medium transition hover:bg-[var(--color-fill-hover)] disabled:opacity-40 focus-ring"
      >
        {multi ? 'Marcar' : 'Enviar'}
      </button>
    </div>
  )
}

// Render dedicado de um AskUserQuestion (substitui o tool card genérico). Mostra
// header + pergunta + opções (label em destaque, description abaixo). Quando
// respondido, marca a(s) opção(ões) escolhida(s). Interatividade V1 só pra
// pergunta ÚNICA (multi-pergunta = tabs, ver `tabs`/`onTabNav`):
// - single-select: clique = onRespond (o ChatView decide dígito-só ou
//   dígito+Enter, conforme `submitOnDigit` do menu parseado).
// - multiSelect: clique = onToggle (checkbox, nunca submete sozinho).
// - "Other" (texto livre): campo de texto inline via onOtherSubmit. No multi-select
//   ele só marca a opção com o texto (sondas 2.1.317/318); o envio é o botão.
// - "Chat about this": botão próprio (onChat), fora da lista de opções.
// Abaixo de 20rem o ícone da opção sobe para a linha de cima e o texto fica com a
// largura do card; acima, ícone e texto lado a lado.
const OPTION_ROW =
  'flex flex-col gap-g0h @xs/decision:flex-row @xs/decision:items-start @xs/decision:gap-g2'

// A última aba do multi-select é a "Submit" da CLI: no card ela é "Enviar".
function tabLabel(label: string): string {
  return label === 'Submit' ? 'Enviar' : label
}

export function QuestionCard({
  questions,
  answers,
  onRespond,
  onToggle,
  onOtherSubmit,
  sentLabel,
  tabs,
  onTabNav,
  onSubmitMulti,
  onChat,
}: Props) {
  const answered = answers != null
  const sent = sentLabel != null && !answered
  const q = questions.length === 1 ? questions[0] : null
  const selectClickable = onRespond != null && !answered && !sent && q != null && !q.multiSelect
  const toggleClickable = onToggle != null && !answered && !sent && q != null && q.multiSelect
  const preview = q?.options.find((o) => o.preview != null)?.preview
  // Multi-pergunta numa só chamada: a barra de abas já indica progresso
  // (rótulos + done), mas "Pergunta X de Y" deixa explícito sem precisar
  // decodificar os chips — undefined pra multi-select puro (ver questionPositionLabel).
  const positionLabel = questionPositionLabel(tabs, q?.multiSelect ?? false)

  return (
    <DecisionCard pending={!answered && !sent} className="text-ui">
      <div className="flex items-center gap-g2 border-b border-[var(--color-hairline)] px-g3 @max-[10rem]/decision:px-g2 @xs/decision:px-g4 py-g2">
        <Icon
          as={MessageCircleQuestion}
          size={14}
          className={`hidden shrink-0 @xs/decision:block ${answered ? 'text-[var(--color-text-dim)]' : 'text-[var(--color-flag-attention)]'}`}
        />
        <span className="font-medium text-[var(--color-text)]">
          {answered ? 'Pergunta respondida' : 'Claude perguntou'}
        </span>
      </div>
      {tabs && tabs.length > 0 && (
        <div className="flex flex-wrap items-center gap-g1 border-b border-[var(--color-hairline)] px-g3 @max-[10rem]/decision:px-g2 @xs/decision:px-g4 py-g1 text-caption">
          {positionLabel && (
            <span className="shrink-0 text-[var(--color-text-dim)]">{positionLabel}</span>
          )}
          <button
            type="button"
            onClick={() => onTabNav?.('prev')}
            disabled={onTabNav == null}
            className="shrink-0 rounded-control p-g0h text-[var(--color-text-dim)] transition hover:text-[var(--color-text)] disabled:opacity-30 focus-ring"
            aria-label="Aba anterior"
          >
            <Icon as={ArrowLeft} size={13} />
          </button>
          <div className="flex flex-1 flex-wrap items-center gap-x-g2 gap-y-g1">
            {tabs.map((t, ti) => (
              <span
                key={ti}
                className={`rounded-control px-g1 py-g0h ${
                  t.done
                    ? 'bg-[var(--color-fill-active)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-dim)]'
                }`}
              >
                {tabLabel(t.label)}
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onTabNav?.('next')}
            disabled={onTabNav == null}
            className="shrink-0 rounded-control p-g0h text-[var(--color-text-dim)] transition hover:text-[var(--color-text)] disabled:opacity-30 focus-ring"
            aria-label="Próxima aba"
          >
            <Icon as={ArrowRight} size={13} />
          </button>
        </div>
      )}
      <div className="flex flex-col gap-g3 px-g3 @max-[10rem]/decision:px-g2 @xs/decision:px-g4 py-g3">
        {questions.map((qq, qi) => {
          const answer = answers?.[qq.question]
          return (
            <div key={qi} className="flex flex-col gap-g1">
              <div className="flex flex-wrap items-baseline gap-x-g2 gap-y-g0h">
                {qq.header && (
                  <span className="max-w-full shrink-0 rounded-control bg-[var(--color-surface-2)] px-g1 @max-[10rem]/decision:px-g0h py-g0h text-caption text-[var(--color-text-dim)]">
                    {qq.header}
                  </span>
                )}
                <span className="min-w-0 break-words text-[var(--color-text)]">{qq.question}</span>
                {qq.multiSelect && (
                  <span className="shrink-0 text-caption text-[var(--color-text-dim)]">
                    (múltipla)
                  </span>
                )}
              </div>
              <div className="flex flex-col gap-g1">
                {qq.options.map((opt, oi) => {
                  const selected = isSelected(answer, opt.label)
                  // Eco otimista do clique: check em tom dim até a resposta real
                  // chegar no transcript e virar `selected`.
                  const sentSelected = sent && opt.label === sentLabel

                  if (opt.sentinel === 'other' && qq === q) {
                    return (
                      <OtherField
                        key={oi}
                        multi={qq.multiSelect}
                        typed={opt.otherText}
                        disabled={onOtherSubmit == null || answered || sent}
                        onSubmit={(text) => onOtherSubmit?.(oi, text)}
                      />
                    )
                  }

                  if (qq.multiSelect) {
                    const content = (
                      <>
                        <Icon
                          as={opt.checked ? SquareCheck : Square}
                          size={13}
                          className={`mt-g0h shrink-0 ${
                            opt.checked ? 'text-[var(--color-text)]' : 'text-[var(--color-text-dim)]'
                          }`}
                        />
                        <div className="min-w-0 break-words">
                          <div className="font-medium text-[var(--color-text)]/90">{opt.label}</div>
                          {opt.description && (
                            <div className="text-caption text-[var(--color-text-dim)]">
                              {opt.description}
                            </div>
                          )}
                        </div>
                      </>
                    )
                    if (toggleClickable) {
                      return (
                        <button
                          key={oi}
                          type="button"
                          onClick={() => onToggle?.(oi, opt.label)}
                          className={`${OPTION_ROW} w-full rounded-control border border-[var(--color-border)] px-g2 py-g1 text-left transition hover:bg-[var(--color-fill-hover)] focus-ring`}
                        >
                          {content}
                        </button>
                      )
                    }
                    return (
                      <div
                        key={oi}
                        className={`${OPTION_ROW} rounded-control border px-g2 py-g1 ${
                          opt.checked
                            ? 'border-[var(--color-text-dim)] bg-[var(--color-fill-active)]'
                            : 'border-[var(--color-border)]'
                        }`}
                      >
                        {content}
                      </div>
                    )
                  }

                  const content = (
                    <>
                      <Icon
                        as={Check}
                        size={13}
                        className={`mt-g0h shrink-0 ${
                          selected
                            ? 'text-[var(--color-text)]'
                            : sentSelected
                              ? 'text-[var(--color-text-dim)]'
                              : 'text-transparent'
                        }`}
                      />
                      <div className="min-w-0 break-words">
                        <div
                          className={`font-medium ${selected ? 'text-[var(--color-text)]' : 'text-[var(--color-text)]/90'}`}
                        >
                          {opt.label}
                        </div>
                        {opt.description && (
                          <div className="text-caption text-[var(--color-text-dim)]">
                            {opt.description}
                          </div>
                        )}
                      </div>
                    </>
                  )
                  if (selectClickable && qq === q) {
                    return (
                      <button
                        key={oi}
                        type="button"
                        onClick={() => onRespond?.(oi, opt.label)}
                        className={`${OPTION_ROW} w-full rounded-control border border-[var(--color-border)] px-g2 py-g1 text-left transition hover:bg-[var(--color-fill-hover)] focus-ring`}
                      >
                        {content}
                      </button>
                    )
                  }
                  return (
                    <div
                      key={oi}
                      className={`${OPTION_ROW} rounded-control border px-g2 py-g1 ${
                        selected
                          ? 'border-[var(--color-text-dim)] bg-[var(--color-fill-active)]'
                          : sentSelected
                            ? 'border-[var(--color-border)] bg-[var(--color-fill-active)]'
                            : 'border-[var(--color-border)]'
                      }`}
                    >
                      {content}
                    </div>
                  )
                })}
              </div>
              {qq === q && qq.multiSelect && toggleClickable && onSubmitMulti && (
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="question-submit-multi"
                  onClick={onSubmitMulti}
                  className="self-start"
                >
                  Enviar respostas
                </Button>
              )}
              {qq === q && onChat && !answered && (
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="question-chat"
                  disabled={sent}
                  onClick={onChat}
                  title="Recusa a pergunta dizendo que você quer esclarecer; depois escreva pelo compositor."
                  className="self-start"
                >
                  <Icon as={MessagesSquare} size={12} />
                  Conversar sobre isso
                </Button>
              )}
              {qq === q && preview && (
                <pre className="max-h-g48 overflow-auto rounded-control border border-[var(--color-border)] bg-[var(--color-bg)]/60 px-g2 py-g1 font-mono text-caption leading-relaxed text-[var(--color-text)]/90">
                  {preview}
                </pre>
              )}
            </div>
          )
        })}
        {!answered && (
          <div className="text-caption text-[var(--color-text-dim)]">
            {sent
              ? 'Resposta enviada…'
              : selectClickable
                ? 'Clique numa opção pra responder — ou escreva no compositor.'
                : toggleClickable
                  ? 'Marque as opções e clique em "Enviar respostas": a revisão vem em seguida.'
                  : 'Aguardando a resposta.'}
          </div>
        )}
      </div>
    </DecisionCard>
  )
}
