import { useState } from 'react'
import {
  AlertCircle,
  Circle,
  Flag,
  MessageSquare,
  Minus,
  MoreHorizontal,
  Pencil,
  Power,
  SquareTerminal,
  Users,
} from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { Menu, type MenuItem } from '@/components/ui/Menu'
import { renderProjectIcon } from '@/components/ui/projectIcon'
import { SessionFeatureLink } from './SessionFeatureLink'
import { ConnectedChips } from './ConnectedChips'
import { HeaderMotherPin, useHeaderMotherPin } from './HeaderMotherPin'
import { headerLayout } from './header-layout'
import { usePanelTier } from './use-panel-tier'
import { MeasureBlocks } from '@/features/brand/MeasureBlocks'
import { contextUsage, formatContextUsage } from './model-context-limits'
import { useNow } from '@/features/feature-room/room-ui'
import { formatRelative, RELATIVE_TIME_TICK_MS, statusDotView } from './status-view'
import type { PaneMode } from '@/store/appStore'
import type { SessionFeature } from './useSessionFeature'
import type { SessionActivity } from '../../../shared/types/ipc'

interface Props {
  projectName: string
  projectIcon?: string | null
  projectColor?: string | null
  repoLabel: string
  repoPath: string
  // Precedência de nome já resolvida pelo Terminal.tsx (activity?.name > title > repoLabel).
  displayTitle: string
  // Valor pra semear o draft de rename — sem fallback pro label do repo
  // (activity?.name ?? title ?? ''), diferente de displayTitle.
  nameValue: string
  isNamed: boolean
  // De onde veio o título quando não é óbvio (ex.: auto-título); vai no tooltip.
  titleHint?: string | null
  canRename: boolean
  onCommitRename: (next: string) => void
  exited: boolean
  activity: SessionActivity | null
  claudeNotFound: boolean
  exitCode: number | null
  error: string | null
  mode: PaneMode
  onToggleMode?: () => void
  // Chat indisponível para esta sessão (provider sem transcript legível): o
  // toggle aparece desabilitado explicando o porquê, em vez de sumir.
  toggleDisabledReason?: string | null
  onMinimize: () => void
  onEndSession: () => void
  // Filha vinculada: o rótulo do Encerrar diz que ela segue ligada à mãe.
  linkedChild?: boolean
  // Passar o bastão: sobe uma sessão LIMPA com o briefing destilado desta. Fica
  // sempre à mão (não só com o contexto no fim) porque trocar de sessão também é
  // decisão deliberada — ex.: virar de assunto sem arrastar a conversa antiga.
  // Ausente = o caller não sabe passar o bastão e a ação some.
  onPassBaton?: () => void
  // Tornar sessão filha: declara esta sessão filha de outra e a manda pro painel
  // da equipe. Ausente = o caller não sabe adotar e a ação some.
  onAdopt?: () => void
  // Motivo de a adoção estar indisponível (ex.: sem transcript no disco). Com
  // motivo, o botão aparece DESABILITADO e explica no tooltip — some sem dizer
  // por quê é o que faz o usuário achar que o app está quebrado.
  adoptDisabledReason?: string | null
  // Rótulo quando a sessão já é (ou foi) filha: o mesmo botão vira "Re-vincular"
  // ou "Vínculo com a mãe". Ausente = "Tornar sessão filha".
  adoptLabel?: string
  // Feature desta sessão. Presente = o header ganha o chip de volta pro dossiê
  // (Features e terminais são áreas exclusivas; sem isto a ida é só de ida).
  feature?: SessionFeature | null
  // Id da sessão no banco. Presente = o header também sabe GRAVAR o vínculo
  // (vincular uma sessão em curso / trocar a frente); ausente deixa só leitura.
  sessionId?: string
  // Repo da sessão — recorta as frentes oferecidas. null = sessão avulsa.
  repoId?: string | null
}

// Header de cada sessão em UMA linha calma:
//   [dot status] [ícone] Projeto · título …… [NN%] [toggle ⇄] [Minus] [Power]
// Regra de ouro: nenhuma informação se perde — o que saiu da vista (label de
// status, tempo relativo, path do repo, detalhe de contexto) vive em
// tooltip/aria-label. Degrada por tier de largura REAL do painel (não da
// janela), da direita pra esquerda:
// - wide/mid: tudo (splits de 3-4 panes caem no mid e o % ainda cabe).
// - narrow: somem % + toggle + título/rename; ficam dot + ícone + Minus + Power.
export function SessionHeader({
  projectName,
  projectIcon,
  projectColor,
  repoLabel,
  repoPath,
  displayTitle,
  nameValue,
  isNamed: _isNamed,
  titleHint = null,
  canRename,
  onCommitRename,
  exited,
  activity,
  claudeNotFound,
  exitCode,
  error,
  mode,
  onToggleMode,
  toggleDisabledReason = null,
  onMinimize,
  onEndSession,
  linkedChild = false,
  onPassBaton,
  onAdopt,
  adoptLabel,
  adoptDisabledReason = null,
  feature = null,
  sessionId,
  repoId = null,
}: Props) {
  const { ref, tier, width } = usePanelTier<HTMLDivElement>()
  const layout = headerLayout(width)
  const [moreOpen, setMoreOpen] = useState(false)
  const motherPin = useHeaderMotherPin(sessionId ?? '')

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  function commitRename() {
    setEditing(false)
    const next = draft.replace(/[\r\n]+/g, ' ').trim()
    // Confirmar sem editar não vira rename: o campo vem preenchido com o
    // auto-título, que deixaria de ser automático (e iria para o /rename do CLI).
    if (next.length === 0 || next === nameValue.trim()) return
    onCommitRename(next)
  }

  const now = useNow(activity?.lastActivityAt && !exited ? RELATIVE_TIME_TICK_MS : null)
  const dot = statusDotView(activity?.status)
  const relTime = activity?.lastActivityAt ? formatRelative(now - activity.lastActivityAt) : null
  // Tooltip carrega tudo que era texto visível: label de status, tempo relativo
  // e o título da atividade corrente reportado pelo claude.
  const dotTooltip = [dot.label, relTime, activity?.title].filter(Boolean).join(' · ')
  // Reusa o cálculo puro de contexto (mesma fonte do ContextUsageIndicator):
  // tokens.context / limite do modelo → pct. A cor sai do limiar do MeasureBlocks.
  const ctxUsage = contextUsage({ tokens: activity?.tokens, model: activity?.model ?? null })
  // Mesmo limiar do /compact (>=85%): daqui pra cima a janela está no fim e as
  // duas saídas passam a ser decisão do minuto, não da semana. É AQUI que o
  // usuário olha (o header é a única superfície de contexto que chega à tela),
  // então é aqui que o bastão sai do discreto e ganha realce ao lado do ctx.
  const ctxCritical = (ctxUsage?.pct ?? 0) >= 85
  const live = !exited && tier !== 'narrow'
  // Bastão crítico fica na linha: é o "o que fazer" ao lado do ctx quase cheio.
  const batonInline = live && onPassBaton && (!layout.secondaryInMenu || ctxCritical)
  const overflow: MenuItem[] = []
  if (live && layout.secondaryInMenu) {
    if (onPassBaton && !ctxCritical)
      overflow.push({ label: 'Passar o bastão', onClick: onPassBaton })
    if (sessionId)
      overflow.push({
        label: motherPin.pinned ? 'Desmarcar como mãe' : 'Marcar como mãe',
        onClick: motherPin.toggle,
      })
    if (onAdopt)
      overflow.push({
        label: adoptLabel ? adoptLabel.split(' — ')[0] : 'Tornar sessão filha',
        onClick: onAdopt,
        disabled: !!adoptDisabledReason,
        title: adoptDisabledReason ?? adoptLabel,
      })
  }
  if (live && layout.toggleInMenu && onToggleMode)
    overflow.push({
      label: mode === 'terminal' ? 'Mudar para Chat' : 'Mudar para Terminal',
      onClick: onToggleMode,
    })

  return (
    <div
      ref={ref}
      className="group flex h-[33px] shrink-0 items-center justify-between gap-3 border-b border-[var(--color-border)] border-b-white/[0.06] bg-gradient-to-b from-[var(--color-surface-2)]/70 to-[var(--color-surface)]/50 px-3.5 text-xs"
      style={{ boxShadow: `inset 2px 0 0 ${projectColor ?? 'var(--color-accent)'}` }}
    >
      <div
        data-testid="header-identity"
        className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden"
      >
        {!exited && (
          <span
            role="status"
            title={dotTooltip}
            aria-label={dotTooltip}
            className={`shrink-0 ${dot.className}`}
          >
            <span
              className={`block h-2 w-2 rounded-full bg-current shadow-[0_0_4px_currentColor] ${
                dot.pulse ? 'animate-pulse' : ''
              }`}
            />
          </span>
        )}
        {projectName && (
          <span className="shrink-0" style={{ color: projectColor ?? 'var(--color-accent)' }}>
            {renderProjectIcon(projectIcon)}
          </span>
        )}
        {tier !== 'narrow' && (feature || sessionId) && (
          <SessionFeatureLink
            feature={feature}
            sessionId={sessionId}
            repoId={repoId}
            iconOnly={layout.featureLinkIconOnly}
          />
        )}
        {tier !== 'narrow' &&
          (editing ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename()
                if (e.key === 'Escape') setEditing(false)
              }}
              placeholder={repoLabel}
              className="w-40 rounded border border-[var(--color-border)] bg-[var(--color-surface-2)] px-1 py-0.5 font-medium outline-none focus:border-[var(--color-accent)]"
            />
          ) : (
            <>
              {/* Path saiu da vista: vive no tooltip do nome e o clique segue copiando. */}
              <button
                type="button"
                onClick={() => {
                  if (repoPath) void navigator.clipboard.writeText(repoPath)
                }}
                title={[displayTitle, titleHint, repoPath && `${repoPath} — clique para copiar`]
                  .filter(Boolean)
                  .join('\n')}
                className="min-w-0 truncate text-left font-medium hover:text-[var(--color-accent)]"
              >
                {projectName && (
                  <>
                    <span className="text-[var(--color-text-dim)]">{projectName}</span>
                    <span className="text-[var(--color-border)]"> · </span>
                  </>
                )}
                {repoLabel && repoLabel !== displayTitle && (
                  <>
                    <span className="text-[var(--color-text-dim)]">{repoLabel}</span>
                    <span className="text-[var(--color-border)]"> / </span>
                  </>
                )}
                {displayTitle}
              </button>
              {/* Lápis só no hover do header — rename continua acessível sem poluir. */}
              <button
                type="button"
                disabled={!canRename}
                onClick={() => {
                  setDraft(nameValue)
                  setEditing(true)
                }}
                title={
                  canRename
                    ? (titleHint ?? 'Renomear sessão')
                    : 'Aguarde a sessão ficar ociosa pra renomear'
                }
                aria-label="Renomear sessão"
                className="shrink-0 text-[var(--color-text-dim)] opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 enabled:hover:text-[var(--color-accent)] disabled:cursor-not-allowed"
              >
                <Icon as={Pencil} size={12} />
              </button>
            </>
          ))}
        {tier !== 'narrow' && sessionId && (
          <ConnectedChips sessionId={sessionId} shrink={layout.chipsShrink} />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 text-[var(--color-text-dim)]">
        {exited &&
          tier !== 'narrow' &&
          (claudeNotFound ? (
            <span className="flex items-center gap-1 text-[var(--color-danger)]">
              <Icon as={AlertCircle} size={13} />
              claude não encontrado
            </span>
          ) : (
            <span className="flex items-center gap-1 text-[var(--color-danger)]">
              <Icon as={Circle} size={9} className="fill-current" />
              encerrada ({exitCode ?? '?'})
            </span>
          ))}
        {error && !claudeNotFound && (
          <span
            className="flex items-center gap-1 text-[var(--color-danger)]"
            title={tier === 'narrow' ? error : undefined}
          >
            <Icon as={AlertCircle} size={13} />
            {tier !== 'narrow' && error}
          </span>
        )}
        {/* Uso de contexto compacto (só NN%); detalhe completo no tooltip. Cabe
            até no mid (~36px; splits de 3-4 panes caem aqui) — some só no
            narrow, junto com o toggle. */}
        {!exited && tier !== 'narrow' && ctxUsage && (
          <div
            title={`Janela de contexto · ${formatContextUsage(ctxUsage)}`}
            className="flex shrink-0 items-center"
          >
            <MeasureBlocks label="ctx" percent={ctxUsage.pct} value={`${ctxUsage.pct}%`} />
          </div>
        )}
        {/* Bastão: some no narrow junto com o toggle (mesma regra de degradação)
            e com a sessão encerrada — sem PTY viva não há transcript a destilar.
            Fica colado no ctx de propósito: acima de 85% os dois formam um par
            ("acabando" + "o que fazer a respeito"). O tooltip é o lugar onde a
            distinção pro /compact é lida, então ele muda com o estado. */}
        {batonInline && (
          <button
            type="button"
            onClick={onPassBaton}
            data-testid="header-pass-baton"
            data-critical={ctxCritical ? 'true' : 'false'}
            title={
              ctxCritical
                ? 'Contexto quase cheio — passar o bastão sobe uma sessão NOVA, de contexto limpo, com um briefing desta. Diferente de /compact, que condensa o histórico desta mesma conversa. Esta sessão continua viva.'
                : 'Passar o bastão — sobe uma sessão nova, de contexto limpo, com um briefing desta. Esta continua viva (diferente de /compact, que condensa esta mesma conversa).'
            }
            aria-label={ctxCritical ? 'Passar o bastão — contexto quase cheio' : 'Passar o bastão'}
            className={
              ctxCritical
                ? 'flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-caption font-medium'
                : 'rounded p-1 hover:bg-[var(--color-surface-2)] hover:text-[var(--color-accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-accent)]'
            }
            style={
              ctxCritical
                ? {
                    borderColor: 'var(--color-warning)',
                    color: 'var(--color-warning)',
                    background: 'color-mix(in srgb, var(--color-warning) 14%, transparent)',
                  }
                : undefined
            }
          >
            <Icon as={Flag} size={13} />
            {ctxCritical && <span>bastão</span>}
          </button>
        )}
        {tier !== 'narrow' && sessionId && !(live && layout.secondaryInMenu) && (
          <HeaderMotherPin sessionId={sessionId} />
        )}
        {/* Adotar: a sessão vira filha de outra e passa a viver no painel da
            equipe. Reinicia o processo (o apelido e o accept-inbound só se fixam
            no exec) — o diálogo avisa antes de confirmar. */}
        {live && !layout.secondaryInMenu && onAdopt && (
          <button
            type="button"
            onClick={onAdopt}
            disabled={!!adoptDisabledReason}
            title={
              adoptDisabledReason ??
              adoptLabel ??
              'Tornar sessão filha — adota esta sessão sob uma mãe e a manda pro painel da equipe (reinicia a sessão; o histórico volta)'
            }
            aria-label={adoptLabel ? adoptLabel.split(' — ')[0] : 'Tornar sessão filha'}
            className="rounded p-1 hover:bg-[var(--color-surface-2)] enabled:hover:text-[var(--color-accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Icon as={Users} size={13} />
          </button>
        )}
        {/* Toggle Terminal⇄Chat em 1 ícone: mostra o modo DESTINO. */}
        {onToggleMode && tier !== 'narrow' && !layout.toggleInMenu && (
          <button
            type="button"
            onClick={onToggleMode}
            title={
              mode === 'terminal'
                ? 'Mudar para Chat — transcript renderizado (PTY segue vivo por baixo)'
                : 'Mudar para Terminal — terminal cru (PTY)'
            }
            aria-label={mode === 'terminal' ? 'Mudar para Chat' : 'Mudar para Terminal'}
            className="rounded p-1 hover:bg-[var(--color-surface-2)] hover:text-[var(--color-accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-accent)]"
          >
            <Icon as={mode === 'terminal' ? MessageSquare : SquareTerminal} size={13} />
          </button>
        )}
        {!onToggleMode && toggleDisabledReason && tier !== 'narrow' && (
          <span
            data-testid="chat-toggle-disabled"
            title={`Chat — ${toggleDisabledReason}`}
            aria-label={`Chat indisponível: ${toggleDisabledReason}`}
            className="cursor-not-allowed rounded p-1 opacity-40"
          >
            <Icon as={MessageSquare} size={13} />
          </span>
        )}
        {overflow.length > 0 && (
          <Menu open={moreOpen} onClose={() => setMoreOpen(false)} items={overflow} portal>
            <button
              type="button"
              data-testid="header-overflow"
              onClick={() => setMoreOpen((v) => !v)}
              title="Mais ações da sessão"
              aria-label="Mais ações da sessão"
              aria-expanded={moreOpen}
              className="rounded p-1 hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-accent)]"
            >
              <Icon as={MoreHorizontal} size={13} />
            </button>
          </Menu>
        )}
        {/* Ícones consistentes com as tabs (lucide): Minus = minimizar, Power =
            encerrar (hover danger). */}
        <button
          type="button"
          onClick={onMinimize}
          title="Minimizar — fecha só a aba; a sessão segue rodando. Sessão comum continua na barra; filha vai para o chip “em 2º plano” da mãe"
          aria-label="Minimizar"
          className="rounded p-1 hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-accent)]"
        >
          <Icon as={Minus} size={13} />
        </button>
        <button
          type="button"
          onClick={onEndSession}
          disabled={exited}
          title={
            linkedChild
              ? 'Encerrar a filha — mata o processo; ela segue vinculada à mãe e pode ser retomada'
              : 'Encerrar o processo claude e fechar a sessão (some do strip)'
          }
          aria-label="Encerrar"
          className="rounded p-1 hover:bg-[var(--color-surface-2)] hover:text-[var(--color-danger)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-danger)] disabled:opacity-40"
        >
          <Icon as={Power} size={13} />
        </button>
      </div>
    </div>
  )
}
