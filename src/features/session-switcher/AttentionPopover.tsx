import { useEffect, useId, useRef, useState } from 'react'
import {
  ChevronDown,
  CircleCheck,
  FolderLock,
  ListChecks,
  ListTree,
  MessageCircleQuestion,
  MessagesSquare,
  ShieldQuestion,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Icon } from '@/components/ui/Icon'
import { handoffsApi, sessionsApi } from '@/lib/ipc'
import { planAcceptsFeedback, planChoices } from '@/features/sessions/chat/plan-choices'
import { useChatFallback } from '@/features/sessions/chat/useChatFallback'
import { useQuickComposerStore } from '@/features/quick-composer/quick-composer-store'
import { GenericMenuCard } from '@/features/sessions/chat/GenericMenuCard'
import { isStepAction } from '../../../shared/tui/menu-actions'
import type { AttentionAction, AttentionMenuSnapshot, TuiMenu } from '../../../shared/types/ipc'
import { isScopedAlwaysLabel, stripUnsafeDisplay } from '../../../shared/tui/permission-request'
import { alwaysHintText, contextLines } from '@/features/sessions/chat/permission-view'
import { deriveChildAllowRule } from '../../../electron/main/services/spawn-flags'
import type { AttentionDetail, AttentionItem } from './attention-queue'
import {
  claimAttentionPopover,
  isClaimedByOther,
  openAttentionItem,
  useAttentionStore,
} from './useAttentionQueue'

interface ReasonMeta {
  label: string
  icon: LucideIcon
  color: string
}

const REASON_META: Record<AttentionDetail, ReasonMeta> = {
  permission: { label: 'Pede permissão', icon: ShieldQuestion, color: 'var(--color-warning)' },
  trust: { label: 'Confiar na pasta?', icon: FolderLock, color: 'var(--color-warning)' },
  question: { label: 'Pergunta pendente', icon: MessageCircleQuestion, color: 'var(--color-info)' },
  plan: { label: 'Plano esperando aprovação', icon: ListChecks, color: 'var(--color-info)' },
  dialog: { label: 'Diálogo aberto', icon: ListTree, color: 'var(--color-text-dim)' },
  'turn-end': { label: 'Terminou o turno', icon: CircleCheck, color: 'var(--color-text-dim)' },
  'handoff-input': {
    label: 'Pergunta pendente',
    icon: MessagesSquare,
    color: 'var(--color-info)',
  },
}

export function reasonMeta(detail: AttentionDetail): ReasonMeta {
  return REASON_META[detail]
}

// Motivos em que dá pra responder daqui: há menu na tela da PTY.
export function isActionableDetail(detail: AttentionDetail | undefined): boolean {
  return (
    detail === 'permission' ||
    detail === 'trust' ||
    detail === 'question' ||
    detail === 'plan' ||
    detail === 'dialog'
  )
}

export interface MenuAction {
  key: string
  label: string
  variant: 'primary' | 'ghost' | 'danger'
  optionIndex: number
  // Label real da opção no buffer: "Sempre" no 2.1.286 libera o diretório pro
  // projeto inteiro, não "sempre este comando" — o usuário precisa ver isso.
  optionLabel: string
}

function findOption(menu: TuiMenu, re: RegExp): number | null {
  return menu.options.find((o) => re.test(o.label))?.index ?? null
}

function action(
  menu: TuiMenu,
  key: string,
  label: string,
  variant: MenuAction['variant'],
  optionIndex: number | null,
): MenuAction[] {
  const option = menu.options.find((o) => o.index === optionIndex)
  return option
    ? [{ key, label, variant, optionIndex: option.index, optionLabel: option.label }]
    : []
}

// Botões por opção REAL do menu (label do buffer), nunca por posição fixa: a
// contagem/ordem muda entre versões da CLI (2.1.286: Yes / always allow / auto
// mode / No). Sem a opção reconhecida o botão não existe.
export function menuActions(menu: TuiMenu): MenuAction[] {
  if (menu.kind === 'permission') {
    return [
      ...action(menu, 'approve', 'Aprovar', 'primary', findOption(menu, /^Yes$/i)),
      ...action(
        menu,
        'always',
        'Sempre',
        'ghost',
        menu.options.find((o) => isScopedAlwaysLabel(o.label))?.index ?? null,
      ),
      ...action(menu, 'deny', 'Negar', 'danger', findOption(menu, /^No\b/i)),
    ]
  }
  if (menu.kind === 'trust') {
    return [
      ...action(menu, 'trust', 'Confiar', 'primary', findOption(menu, /trust this folder/i)),
      ...action(menu, 'exit', 'Sair', 'danger', findOption(menu, /^No\b/i)),
    ]
  }
  // Plano responde por intent, não por dígito: ver PlanActions.
  if (menu.kind === 'plan') return []
  // Revisão do multi-select: no 2.1.318 Cancel recusa a pergunta inteira.
  if (menu.kind === 'question_review') {
    return [
      ...action(menu, 'review-submit', 'Enviar respostas', 'primary', findOption(menu, /^Submit answers$/i)),
      ...action(menu, 'review-cancel', 'Recusar responder', 'danger', findOption(menu, /^Cancel$/i)),
    ]
  }
  // Multi-select tem os próprios controles (MultiSelectActions).
  if (menu.kind !== 'question' || menu.multiSelect || menu.tabs) return []
  return menu.options
    .filter((o) => o.sentinel == null)
    .map((o) => ({
      key: `opt-${o.index}`,
      label: o.label,
      variant: 'ghost',
      optionIndex: o.index,
      optionLabel: o.label,
    }))
}

// Pergunta única: single-select sem abas, ou multi-select com a linha Submit (2.1.317).
function singleQuestion(menu: TuiMenu): boolean {
  if (menu.kind !== 'question') return false
  if (!menu.tabs) return !menu.multiSelect
  return menu.multiSelect && menu.submitRow != null && menu.tabs.length === 2
}

function otherOptionIndex(menu: TuiMenu): number | null {
  if (!singleQuestion(menu)) return null
  return menu.options.find((o) => o.sentinel === 'other' && o.otherText == null)?.index ?? null
}

function hasChat(menu: TuiMenu): boolean {
  return singleQuestion(menu) && menu.options.some((o) => o.sentinel === 'chat')
}

// Checkboxes + Enviar do multi-select: marcar é passo (o menu é relido), enviar abre a
// revisão, que chega como outro menu.
function MultiSelectActions({
  menu,
  disabled,
  send,
}: {
  menu: TuiMenu
  disabled: boolean
  send: (act: AttentionAction) => void
}) {
  if (!singleQuestion(menu) || !menu.multiSelect) return null
  return (
    <div className="flex flex-col gap-g1" data-testid="attention-multi">
      <div className="flex flex-wrap gap-g1">
        {menu.options
          .filter((o) => o.sentinel == null)
          .map((o) => (
            <Button
              key={o.index}
              data-testid={`attention-toggle-${o.index}`}
              aria-pressed={o.checked === true}
              variant={o.checked ? 'primary' : 'ghost'}
              disabled={disabled}
              className="!px-g3 !py-g1 text-caption"
              onClick={() => send({ kind: 'toggle', optionIndex: o.index })}
            >
              {o.checked ? '☑' : '☐'} {stripUnsafeDisplay(o.label)}
            </Button>
          ))}
      </div>
      {menu.options.find((o) => o.sentinel === 'other' && o.otherText != null) && (
        <p className="text-[var(--color-text-dim)]">
          Outra:{' '}
          {stripUnsafeDisplay(menu.options.find((o) => o.sentinel === 'other')?.otherText ?? '')}
        </p>
      )}
      <Button
        data-testid="attention-submit-multi"
        variant="primary"
        disabled={disabled}
        className="!px-g3 !py-g1 self-start text-caption"
        title="Abre a revisão das respostas"
        onClick={() => send({ kind: 'submit-multi' })}
      >
        Enviar respostas
      </Button>
    </div>
  )
}

// Mesma leitura do card de permissão do chat: um só lugar entende a caixa da TUI.
export { alwaysHintText, contextLines }

function MenuContext({ menu }: { menu: TuiMenu }) {
  if (!menu.context) return null
  const lines = contextLines(menu.context)
  if (lines.length === 0) return null
  // Inteiro: quem aprova precisa ver o comando todo, não só o fim dele.
  return (
    <pre
      data-testid="attention-context"
      className="max-h-g40 overflow-auto whitespace-pre-wrap break-all rounded-control border border-[var(--color-border)] bg-[var(--color-bg)] px-g2 py-g1 font-mono text-caption leading-snug text-[var(--color-text-dim)]"
    >
      {lines.join('\n')}
    </pre>
  )
}

function OtherAnswer({
  disabled,
  onSend,
  label = 'Outra resposta',
  testId = 'attention-other-input',
}: {
  disabled: boolean
  onSend: (text: string) => void
  label?: string
  testId?: string
}) {
  const [text, setText] = useState('')
  const canSend = !disabled && text.trim() !== ''
  return (
    <div className="flex items-center gap-g2 rounded-control border border-[var(--color-border)] px-g2 py-g1">
      <input
        type="text"
        value={text}
        disabled={disabled}
        data-testid={testId}
        aria-label={label}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && canSend) onSend(text)
        }}
        placeholder={`${label}…`}
        className="min-w-0 flex-1 bg-transparent text-caption text-[var(--color-text)] outline-none placeholder:text-[var(--color-text-dim)]"
      />
      <Button
        variant="ghost"
        className="!px-g2 !py-g0h text-caption"
        disabled={!canSend}
        onClick={() => onSend(text)}
      >
        Enviar
      </Button>
    </div>
  )
}

const ERROR_NOTICE: Record<string, string> = {
  'menu-changed': 'O menu mudou desde que você abriu — confira as opções de novo.',
  'no-menu': 'O menu já não está na tela.',
  'not-running': 'A sessão encerrou.',
  'invalid-action': 'Essa opção não existe mais no menu.',
  busy: 'Outra resposta a este menu já está a caminho.',
}

// Relê o menu a cada volta do status (waiting→working→waiting): o motivo publicado
// continua 'permission' entre dois prompts seguidos, só o status denuncia a troca.
function useAttentionMenu(item: AttentionItem, onFresh: () => void) {
  const [snapshot, setSnapshot] = useState<AttentionMenuSnapshot | null | undefined>(undefined)
  const actionable = isActionableDetail(item.detail)
  const onFreshRef = useRef(onFresh)
  onFreshRef.current = onFresh
  useEffect(() => {
    if (!actionable || !item.sessionId) {
      setSnapshot(null)
      return
    }
    let cancelled = false
    void sessionsApi.attentionMenu(item.sessionId).then((snap) => {
      if (cancelled) return
      setSnapshot(snap)
      onFreshRef.current()
    })
    return () => {
      cancelled = true
    }
  }, [actionable, item.sessionId, item.detail, item.liveStatus])
  return [snapshot, setSnapshot] as const
}

// Fixado pelo Alt+A o foco ainda está no xterm, que engole o Tab e manda o Esc pra
// TUI (cancelando o prompt que o popover existe pra responder): o popover toma o
// foco — depois do foco que a aba recém-aberta dá ao xterm — e devolve ao fechar.
function useDialogFocus(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!enabled) return
    let origin: HTMLElement | null = null
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        const active = document.activeElement
        origin = active instanceof HTMLElement ? active : null
        ref.current?.focus()
      })
    })
    return () => {
      cancelAnimationFrame(raf)
      if (origin?.isConnected) origin.focus()
    }
  }, [enabled])
  return ref
}

interface PopoverProps {
  item: AttentionItem
  onClose?: () => void
  // Fixado abaixo do HUD: vira diálogo e toma o foco.
  pinned?: boolean
}

// O menu real da tela + as ações dele (Aprovar/Negar/Sempre/Responder). O clique
// manda só a intenção + o fingerprint/menuSeq do menu exibido: o main re-parseia a
// tela e recusa se mudou (aí mostramos o menu novo, nunca digitamos às cegas).
// Também mora no cartão aberto do mapa — por isso sem moldura nem cabeçalho.
// O cabeçalho do menu vem da TUI em inglês; no meio da UI em pt-BR ele vira o
// equivalente (o original fica no tooltip). Pergunta desconhecida passa como veio.
const QUESTION_PT: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^Do you want to proceed\?$/i, () => 'Quer continuar?'],
  [/Claude has written up a plan.*Would you like to proceed\?$/i, () => 'Plano pronto. Como seguir?'],
  [/^Do you want to make this edit to (.+)\?$/i, (m) => `Aplicar esta edição em ${m[1]}?`],
  [/^Do you want to create (.+)\?$/i, (m) => `Criar ${m[1]}?`],
  [/^Do you want to allow (.+)\?$/i, (m) => `Permitir ${m[1]}?`],
]

export function questionPt(question: string): string {
  const q = question.trim()
  for (const [re, pt] of QUESTION_PT) {
    const m = q.match(re)
    if (m) return pt(m)
  }
  return question
}

// Item de sessão-filha: o card da crew ou qualquer item amarrado a um handoff.
function isChildItem(item: AttentionItem): boolean {
  return item.kind === 'crew' || Boolean(item.handoffId)
}

export function AttentionMenuPanel({ item }: { item: AttentionItem }) {
  const [notice, setNotice] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useAttentionMenu(item, () => setNotice(null))
  const [sending, setSending] = useState(false)
  const menu = snapshot?.menu ?? null
  const actions = menu ? menuActions(menu) : []
  const allPlan = menu?.kind === 'plan' ? planChoices(menu) : null
  const plan = allPlan?.filter((c) => !c.confirm) ?? null
  const planHidesBypass = allPlan != null && allPlan.length > (plan?.length ?? 0)
  const unrecognized = snapshot === null && isActionableDetail(item.detail) && !notice
  const generic = menu && (menu.kind === 'menu' || menu.kind === 'nudge') ? menu : null
  useChatFallback(
    unrecognized && item.detail && item.detail !== 'turn-end' && item.detail !== 'handoff-input'
      ? item.detail === 'dialog'
        ? 'menu'
        : item.detail
      : null,
    'popover-unrecognized',
  )
  const otherIndex = menu ? otherOptionIndex(menu) : null
  const alwaysAction = actions.find((a) => a.key === 'always')
  const alwaysOption = menu?.options.find((o) => o.index === alwaysAction?.optionIndex)
  const alwaysHint = alwaysAction
    ? alwaysHintText(alwaysAction.optionLabel, alwaysOption?.description)
    : undefined

  // "Sempre permitir para filhas": só em filha, só em pedido de permissão com
  // regra derivável (o main revalida) e só se dá pra aprovar o menu atual.
  const approveAction = actions.find((a) => a.key === 'approve')
  const childRule =
    isChildItem(item) && menu?.kind === 'permission' && approveAction
      ? deriveChildAllowRule(menu.request?.tool, menu.request?.command)
      : null

  async function alwaysForChildren() {
    if (!menu || !approveAction) return
    setSending(true)
    const learned = await handoffsApi.learnChildRule({
      tool: menu.request?.tool,
      command: menu.request?.command,
    })
    setSending(false)
    if (!learned.ok) {
      setNotice(learned.reason)
      return
    }
    const sent = await send({ kind: 'select', optionIndex: approveAction.optionIndex })
    if (sent) setNotice(`Aprovado. Regra ${learned.rule} vale para as próximas filhas.`)
  }

  async function send(act: AttentionAction): Promise<boolean> {
    if (!snapshot || !item.sessionId) return false
    setSending(true)
    const res = await sessionsApi.attentionRespond({
      sessionId: item.sessionId,
      fingerprint: snapshot.fingerprint,
      menuSeq: snapshot.menuSeq,
      action: act,
    })
    setSending(false)
    if (res.ok) {
      // Sem snapshot, sem botões: um 2º clique no menu velho iria pro PRÓXIMO prompt.
      setSnapshot(null)
      if (menu && isStepAction(menu, act)) {
        // O mesmo diálogo segue na tela com outro estado (checkbox, aba): relê.
        setNotice(null)
        const sessionId = item.sessionId
        window.setTimeout(() => {
          void sessionsApi.attentionMenu(sessionId).then((snap) => setSnapshot(snap))
        }, 300)
        return true
      }
      setNotice('Resposta enviada.')
      return true
    }
    setSnapshot(res.snapshot)
    setNotice(ERROR_NOTICE[res.error] ?? 'Não deu pra responder daqui.')
    return false
  }

  return (
    <>
      {menu?.question && (
        <p className="text-ui leading-snug" title={menu.question}>
          {questionPt(stripUnsafeDisplay(menu.question))}
        </p>
      )}
      {menu && <MenuContext menu={menu} />}
      {snapshot === undefined && isActionableDetail(item.detail) && (
        <p className="text-[var(--color-text-dim)]">Lendo o menu…</p>
      )}
      {unrecognized && (
        <p className="text-[var(--color-text-dim)]">
          Não deu pra ler o menu desta tela. Abra a sessão para responder.
        </p>
      )}
      {generic && (
        <GenericMenuCard
          bare
          menu={generic}
          sent={sending}
          // Fora do chat, um diálogo da CLI (ex. "Restore conversation" do /rewind) só
          // fecha ou troca de aba: escolher fica pra sessão, junto do transcript.
          onSelect={
            generic.kind === 'menu' ? undefined : (optionIndex) => void send({ kind: 'select', optionIndex })
          }
          onEsc={() => void send({ kind: 'esc' })}
          onTab={(direction) => void send({ kind: 'tab', direction })}
        />
      )}
      {menu && <MultiSelectActions menu={menu} disabled={sending} send={(a) => void send(a)} />}

      {actions.length > 0 && (
        <div className="flex flex-wrap gap-g1">
          {actions.map((a) => (
            <Button
              key={a.key}
              data-testid={`attention-action-${a.key}`}
              variant={a.variant}
              disabled={sending}
              className="!px-g3 !py-g1 text-caption"
              title={a.optionLabel}
              onClick={() => void send({ kind: 'select', optionIndex: a.optionIndex })}
            >
              {a.label}
            </Button>
          ))}
          {childRule && (
            <Button
              data-testid="attention-action-always-children"
              variant="ghost"
              disabled={sending}
              className="!px-g3 !py-g1 text-caption"
              title={`Aprova agora e grava ${childRule} no allow de todas as filhas`}
              onClick={() => void alwaysForChildren()}
            >
              Sempre permitir para filhas
            </Button>
          )}
        </div>
      )}
      {plan && (
        <div className="flex flex-wrap gap-g1">
          {plan.map((c) => (
            <Button
              key={c.intent}
              data-testid={`attention-plan-${c.intent}`}
              variant={c.tone === 'secondary' ? 'ghost' : c.tone}
              disabled={sending}
              className="!px-g3 !py-g1 text-caption"
              title={c.optionLabel}
              onClick={() => void send({ kind: 'plan', intent: c.intent })}
            >
              {c.label}
            </Button>
          ))}
          <Button
            data-testid="attention-plan-reject"
            variant="ghost"
            disabled={sending}
            className="!px-g3 !py-g1 text-caption"
            title="Esc: rejeita o plano sem mandar mudanças"
            onClick={() => void send({ kind: 'plan', intent: 'reject' })}
          >
            Descartar
          </Button>
          {planHidesBypass && (
            <p data-testid="attention-plan-bypass-hint" className="w-full text-[var(--color-text-dim)]">
              Aprovar com bypass só pelo card do chat, que mostra o plano.
            </p>
          )}
        </div>
      )}
      {menu && planAcceptsFeedback(menu) && (
        <OtherAnswer
          disabled={sending}
          label="Pedir mudanças no plano"
          testId="attention-plan-feedback"
          onSend={(text) => void send({ kind: 'plan', intent: 'feedback', text })}
        />
      )}
      {alwaysHint && (
        <p data-testid="attention-always-hint" className="text-[var(--color-text-dim)]">
          Sempre: {alwaysHint}
        </p>
      )}
      {otherIndex != null && (
        <OtherAnswer
          disabled={sending}
          label={menu?.multiSelect ? 'Outra (marca com o texto)' : 'Outra resposta'}
          onSend={(text) => void send({ kind: 'other', optionIndex: otherIndex, text })}
        />
      )}
      {menu && hasChat(menu) && (
        <Button
          variant="ghost"
          data-testid="attention-chat"
          disabled={sending}
          className="!px-g3 !py-g1 self-start text-caption"
          title="Recusa a pergunta dizendo que você quer esclarecer; depois escreva para a sessão."
          onClick={() => void send({ kind: 'chat' })}
        >
          Conversar sobre isso
        </Button>
      )}
      {notice && (
        <p data-testid="attention-notice" className="text-[var(--color-text-dim)]">
          {notice}
        </p>
      )}
    </>
  )
}

// Por que a sessão precisa de você + as ações do menu real, sem abrir o terminal.
export function AttentionPopover({ item, onClose, pinned = false }: PopoverProps) {
  const rootRef = useDialogFocus(pinned)
  const titleId = useId()
  const meta = item.detail ? REASON_META[item.detail] : null

  return (
    <div
      ref={rootRef}
      data-testid="attention-popover"
      data-detail={item.detail ?? ''}
      role={pinned ? 'dialog' : undefined}
      aria-labelledby={pinned ? titleId : undefined}
      tabIndex={pinned ? -1 : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !onClose) return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
      className="flex w-[340px] max-w-[80vw] flex-col gap-g2 rounded-card border p-g3 text-caption shadow-elevation-3 outline-none"
      style={{
        background: 'var(--color-surface-2)',
        borderColor: 'var(--color-border)',
        color: 'var(--color-text)',
      }}
    >
      <div className="flex items-center gap-g2">
        {meta && (
          <Icon as={meta.icon} size={14} className="shrink-0" style={{ color: meta.color }} />
        )}
        <span id={titleId} className="font-semibold">
          {meta?.label ?? 'Aguardando você'}
        </span>
        <span className="min-w-0 flex-1 truncate text-[var(--color-text-dim)]">
          {[item.projectName, item.title].filter(Boolean).join(' · ')}
        </span>
        {onClose && (
          <button
            type="button"
            aria-label="Fechar"
            onClick={onClose}
            className="rounded-control p-g0h text-[var(--color-text-dim)] hover:text-[var(--color-text)]"
          >
            <Icon as={X} size={12} />
          </button>
        )}
      </div>

      <AttentionMenuPanel item={item} />

      <div className="flex justify-end gap-g1">
        {/* Filha do dock fica fora dos alvos de envio: fala com ela pelo CrewPeek. */}
        {item.detail === 'turn-end' && item.kind !== 'crew' && item.sessionId && (
          <Button
            variant="ghost"
            data-testid="attention-send-message"
            className="!px-g3 !py-g1 text-caption"
            onClick={() => {
              useQuickComposerStore.getState().openFor(item.sessionId)
              onClose?.()
            }}
          >
            Enviar mensagem
          </Button>
        )}
        <Button
          variant="ghost"
          data-testid="attention-open"
          className="!px-g3 !py-g1 text-caption"
          onClick={() => {
            openAttentionItem(item)
            onClose?.()
          }}
        >
          Abrir
        </Button>
      </div>
    </div>
  )
}

function QueueRow({
  item,
  expanded,
  onToggle,
}: {
  item: AttentionItem
  expanded: boolean
  onToggle: () => void
}) {
  const meta = item.detail ? REASON_META[item.detail] : null
  const panelId = useId()
  return (
    <li className="flex flex-col gap-g1">
      <button
        type="button"
        data-testid="attention-queue-item"
        data-key={item.key}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        onClick={onToggle}
        className="flex w-full items-center gap-g2 rounded-control px-g2 py-g1 text-left hover:bg-[var(--color-surface)]"
      >
        <Icon
          as={meta?.icon ?? MessageCircleQuestion}
          size={13}
          className="shrink-0"
          style={{ color: meta?.color ?? 'var(--color-text-dim)' }}
        />
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        <span className="shrink-0 text-[var(--color-text-dim)]">{meta?.label ?? 'aguardando'}</span>
      </button>
      {expanded && (
        <div id={panelId}>
          <AttentionPopover item={item} />
        </div>
      )}
    </li>
  )
}

// Lista da fila a partir da TitleBar: cada item abre o popover inline. É o 2º
// segmento do controle "N sua vez" (que continua pulando para a próxima, Alt+A) e
// herda dele a cor; este botão só mostra a lista.
export function AttentionQueueButton({ queue }: { queue: AttentionItem[] }) {
  const [open, setOpen] = useState(false)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const claim = useAttentionStore((s) => s.popoverClaim)
  const expandedSession = queue.find((i) => i.key === expandedKey)?.sessionId

  useEffect(() => {
    if (isClaimedByOther(claim, expandedSession, 'list')) setExpandedKey(null)
  }, [claim, expandedSession])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [open])

  if (queue.length === 0) return null
  return (
    <div
      ref={ref}
      className="relative"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <button
        type="button"
        data-testid="titlebar-attention-list"
        aria-label="Ver a fila de atenção"
        aria-expanded={open}
        title="Ver a fila de atenção"
        onClick={() => setOpen((v) => !v)}
        onDoubleClick={(e) => e.stopPropagation()}
        className="flex h-g7 w-g6 items-center justify-center rounded-r-control transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] focus-ring"
      >
        <Icon as={ChevronDown} size={12} />
      </button>
      {/* Ancorada à direita: o controle fica a ~150px da borda da janela e a lista,
          com 360px, sairia da tela se crescesse para a direita. */}
      {open && (
        <div
          data-testid="attention-queue-list"
          className="absolute right-0 top-full z-[1200] mt-g2 w-[360px] max-w-[85vw] rounded-card border p-g1 text-caption shadow-elevation-3"
          style={{ background: 'var(--color-surface-2)', borderColor: 'var(--color-border)' }}
        >
          <ul className="flex max-h-[70vh] flex-col gap-g0h overflow-auto">
            {queue.map((item) => (
              <QueueRow
                key={item.key}
                item={item}
                expanded={expandedKey === item.key}
                onToggle={() => {
                  if (expandedKey === item.key) {
                    setExpandedKey(null)
                    return
                  }
                  claimAttentionPopover(item.sessionId, 'list')
                  setExpandedKey(item.key)
                }}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
