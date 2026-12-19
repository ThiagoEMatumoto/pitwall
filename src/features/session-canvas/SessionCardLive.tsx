import { Button } from '@/components/ui/primitives'
import { useState, type ReactNode } from 'react'
import { Clock, CornerDownLeft, ShieldAlert } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { handoffsApi, sendToApi } from '@/lib/ipc'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useLiveSessionCore } from '@/store/live-session-selectors'
import { useHandoffsStore } from '@/store/handoffsStore'
import { dockCrew } from '@/features/handoffs/crew'
import { revealChildOnUserMessage } from '@/features/handoffs/reveal-child'
import {
  AttentionMenuPanel,
  isActionableDetail,
} from '@/features/session-switcher/AttentionPopover'
import { resultNotice } from '@/features/quick-composer/QuickComposer'
import { useSendTargets } from '@/features/quick-composer/quick-composer-store'
import { defaultWhen } from '@/features/quick-composer/target-search'
import type { SessionGraphNode } from '../../../shared/types/session-graph'
import type { SendPromptWhen } from '../../../shared/types/send-prompt'
import { useCardViewStore } from './card-view-store'
import { CARD_PREVIEW_LINES, cardPreviewLines, cwdFooter, segmentColor } from './card-tail'
import { bannerOnlyText } from './card-display'
import { useMapLive } from './map-live'

// Tudo que é interativo dentro do cartão fica fora dos gestos do mapa: sem isto
// clicar no campo arrastava o cartão, a roda dava zoom e o clique abria o peek.
export function Interactive({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={`nodrag nopan nowheel ${className}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
}

// Saída ao vivo: as últimas linhas da tela espelhada no main (já sem moldura —
// tail-chrome.ts), empurradas só enquanto o cartão está aberto e visível
// (assinatura no SessionMap). A caixa tem a altura das linhas que existem: com
// altura fixa sobrava 60-70% de preto e o texto colado no fundo.
export const CARD_TAIL_LINES = 10

// A mãe (MotherCard) pede mais linhas e uma fonte maior: é a sessão que se lê.
// `window` = quantas linhas do fim da tela entram; `lines` = quantas preenchidas
// aparecem (as vazias caem antes do corte).
export function LiveTail({
  node,
  window: windowLines = CARD_TAIL_LINES,
  lines: visibleLines = CARD_PREVIEW_LINES,
  fontPx = 11,
}: {
  node: SessionGraphNode
  window?: number
  lines?: number
  fontPx?: number
}) {
  const tail = useCardViewStore((s) => s.tails[node.sessionId])
  if (!tail || tail.lines.length === 0) {
    return (
      <p className="shrink-0 text-caption text-[var(--color-text-dim)]">
        {!tail
          ? node.provider === 'claude'
            ? 'Lendo a tela…'
            : 'Sem espelho da tela para este agente.'
          : 'Tela vazia.'}
      </p>
    )
  }
  const lines = cardPreviewLines(tail.lines.slice(-windowLines), visibleLines)
  const footer = cwdFooter(node.repoLabel)
  if (!lines) {
    // Só o banner de boot na tela: sessão/cwd/nome não dizem nada. O propósito
    // já aparece na linha de cima (PurposeLine); sem ele, a dica do handoff.
    return (
      <div data-testid="card-live-tail" data-banner-only className="flex shrink-0 flex-col gap-g0h">
        <p className="line-clamp-2 text-caption text-[var(--color-text-dim)]">
          {bannerOnlyText(node)}
        </p>
        {footer && <CwdFooter text={footer} />}
      </div>
    )
  }
  return (
    <div className="flex min-h-0 shrink flex-col gap-g0h">
    <div
      data-testid="card-live-tail"
      className="nowheel flex min-h-0 shrink flex-col justify-end overflow-hidden rounded-control border border-[var(--color-border)] bg-[var(--color-bg)] px-g2 py-g1"
    >
      <pre
        className="overflow-hidden whitespace-pre font-mono leading-[1.35] text-[var(--color-text)]"
        style={{ fontSize: fontPx }}
      >
        {lines.map((line, i) => (
          <div key={i}>
            {line.length === 0
              ? ' '
              : line.map((seg, j) => (
                  <span
                    key={j}
                    style={{
                      color: segmentColor(seg),
                      fontWeight: seg.b ? 600 : undefined,
                      opacity: seg.d ? 0.55 : undefined,
                    }}
                  >
                    {seg.t}
                  </span>
                ))}
          </div>
        ))}
      </pre>
    </div>
    {footer && <CwdFooter text={footer} />}
    </div>
  )
}

function CwdFooter({ text }: { text: string }) {
  return (
    <span
      data-testid="card-cwd"
      className="truncate font-mono text-caption text-[var(--color-text-dim)] opacity-70"
    >
      {text}
    </span>
  )
}

// Menu na tela (permissão/pergunta/confiar): os mesmos botões do popover de
// atenção, com fingerprint + menuSeq. Pergunta de handoff: o texto, e a resposta
// vai pela barra abaixo (canal do handoff).
export function CardAttention({ node }: { node: SessionGraphNode }) {
  const item = useMapLive().attention.get(node.sessionId)
  const handoff = useHandoffsStore((s) =>
    node.childOfHandoffId ? s.handoffs.find((h) => h.id === node.childOfHandoffId) : undefined,
  )
  const question =
    node.attentionReason === 'handoff-input' ? (handoff?.pendingQuestion ?? null) : null
  if (!question && !(item && isActionableDetail(item.detail))) return null
  return (
    <Interactive className="max-h-[55%] shrink-0 overflow-y-auto">
      <div
        data-testid="card-attention"
        className="flex flex-col gap-g1 rounded-control border p-g2 text-caption text-[var(--color-text)]"
        style={{
          borderColor: 'color-mix(in srgb, var(--color-flag-attention) 55%, transparent)',
          background: 'color-mix(in srgb, var(--color-flag-attention) 8%, var(--color-surface))',
        }}
      >
        {question ? (
          <>
            <span className="text-caption font-medium text-[var(--color-flag-attention)]">
              A filha perguntou:
            </span>
            <p className="whitespace-pre-wrap">{question}</p>
          </>
        ) : (
          item && <AttentionMenuPanel item={item} />
        )}
      </div>
    </Interactive>
  )
}

function useCrewHandoffId(node: SessionGraphNode): string | null {
  return useHandoffsStore((s) =>
    node.childOfHandoffId && dockCrew(s.handoffs).some((h) => h.id === node.childOfHandoffId)
      ? node.childOfHandoffId
      : null,
  )
}

// Barra de prompt do cartão: mesmas regras do QuickComposer (sessions:send-prompt
// decide e recusa — menu aberto, texto não enviado, tela não reconhecida — e o
// "quando terminar" espera o fim do turno). Filha do dock fala pelo canal do
// handoff, como no CrewPeek: só ele encerra o needs_input.
// size 'large': a barra da mãe — 2 linhas, 14px, botões maiores e sempre à vista.
export function CardPromptBar({
  node,
  size = 'normal',
}: {
  node: SessionGraphNode
  size?: 'normal' | 'large'
}) {
  const large = size === 'large'
  const targets = useSendTargets()
  const tail = useCardViewStore((s) => s.tails[node.sessionId])
  const live = useLiveSessionCore(node.sessionId)
  const crewHandoffId = useCrewHandoffId(node)
  const [text, setText] = useState('')
  const [whenChoice, setWhenChoice] = useState<SendPromptWhen | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  const target = targets.find((t) => t.sessionId === node.sessionId) ?? {
    sessionId: node.sessionId,
    alias: node.title,
    status: live?.status ?? node.status,
    attentionReason: live?.attentionReason,
  }
  const hasMenu = tail?.hasMenu ?? false
  const when = whenChoice ?? defaultWhen(target, hasMenu)
  // O canal do handoff não tem fila: com menu na tela o Enter o responderia.
  const disabled = !live || sending || (crewHandoffId != null && hasMenu)

  async function submit() {
    const body = text.trim()
    if (!body || disabled) return
    setSending(true)
    setNotice(null)
    try {
      // Pelo mapa a aba da filha nasce em segundo plano: quem escreve fica no cartão.
      await revealChildOnUserMessage(node.sessionId, { focus: false })
      if (crewHandoffId) {
        await handoffsApi.sendMessage({ id: crewHandoffId, text: body })
        setText('')
        setNotice('Enviado para a filha.')
        await useHandoffsStore.getState().load()
        return
      }
      const res = await sendToApi.send({ sessionId: node.sessionId, text: body, when })
      if (res.ok) setText('')
      setNotice(resultNotice(res, target))
    } catch (err) {
      setNotice(err instanceof Error ? ipcErrorMessage(err) : 'Não deu pra enviar — tente de novo.')
    } finally {
      setSending(false)
    }
  }

  const warning = hasMenu
    ? crewHandoffId
      ? 'Responda o menu acima antes de escrever para ela'
      : 'Responda o menu acima — ou deixe na fila para quando ela terminar'
    : tail?.inputDirty
      ? 'Há texto não enviado no prompt dela'
      : null
  const queued = when === 'on-idle'

  return (
    <Interactive className="shrink-0">
      {warning && (
        <p
          data-testid="card-prompt-warning"
          className={`mb-g1 flex items-center gap-g1 text-[var(--color-text-dim)] ${large ? 'text-label' : 'text-caption'}`}
        >
          <Icon as={ShieldAlert} size={11} /> {warning}
        </p>
      )}
      <form
        className="flex items-center gap-g1"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <textarea
          data-testid="card-prompt"
          data-size={size}
          value={text}
          rows={large ? 2 : 1}
          disabled={!live}
          onChange={(e) => {
            setText(e.target.value)
            setNotice(null)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder={!live ? 'Sessão sem PTY viva' : `Mensagem para ${target.alias}…`}
          className={`min-w-0 flex-1 resize-none rounded-control border border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)] focus-ring transition focus:border-[var(--color-accent)] disabled:opacity-50 ${
            large
              ? 'min-h-[52px] rounded-control px-g3 py-g2 text-ui leading-snug focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_22%,transparent)]'
              : // Estreito (com "agora" ao lado), o placeholder quebrava em 2 linhas
                // com barra de rolagem: vazio, fica numa linha só, com reticências.
                `min-h-[28px] px-g2 py-g1 text-label placeholder:truncate ${text ? '' : 'overflow-hidden'}`
          }`}
        />
        {!crewHandoffId && (
          <Button size="sm" variant="secondary"
            type="button"
            disabled={!live || sending}
            data-testid="card-prompt-when"
            data-when={when}
            aria-pressed={queued}
            aria-label={queued ? 'Enviar quando ela terminar' : 'Enviar agora'}
            onClick={() => setWhenChoice(queued ? 'now' : 'on-idle')}
            title={
              queued
                ? 'Enviar quando ela terminar (ligado): espera o fim do turno, sem menu na tela. Clique para enviar agora'
                : 'Enviar agora (a TUI enfileira se ela estiver trabalhando). Clique para enviar quando ela terminar'
            }
            className={`focus-ring flex h-auto shrink-0 items-center gap-g1 rounded-control border transition ${
              large ? 'self-stretch px-g2 text-label' : 'px-g1 py-g1 text-caption'
            } ${
              queued
                ? 'enabled:border-[var(--color-accent)] enabled:bg-[color-mix(in_srgb,var(--color-accent)_16%,transparent)] enabled:text-[var(--color-accent)]'
                : 'enabled:border-[var(--color-border)] enabled:text-[var(--color-text-dim)] enabled:hover:text-[var(--color-text)]'
            }`}
          >
            <Icon as={Clock} size={large ? 14 : 12} />
            {queued ? 'ao terminar' : 'agora'}
          </Button>
        )}
        <Button size="sm" variant="secondary"
          type="submit"
          disabled={disabled || text.trim() === ''}
          title="Enviar (Enter)"
          aria-label="Enviar"
          className={`focus-ring h-auto shrink-0 rounded-control border enabled:border-[var(--color-accent)] enabled:text-[var(--color-accent)] transition ${
            large
              ? 'self-stretch enabled:bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)] px-g3 enabled:hover:bg-[color-mix(in_srgb,var(--color-accent)_24%,transparent)]'
              : 'p-g1'
          }`}
        >
          <Icon as={CornerDownLeft} size={large ? 16 : 13} />
        </Button>
      </form>
      {notice && (
        <p
          data-testid="card-prompt-notice"
          className={`mt-g0h truncate text-[var(--color-text-dim)] ${large ? 'text-label' : 'text-caption'}`}
          title={notice}
        >
          {notice}
        </p>
      )}
    </Interactive>
  )
}
