import { useState, type ReactNode } from 'react'
import {
  AlertCircle,
  Circle,
  Flag,
  MessageSquare,
  Minus,
  MoreHorizontal,
  Pencil,
  Power,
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
import { ModeSegmented } from './ModeSegmented'
import { modelDisplayName } from './header-telemetry'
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

const ICON_BUTTON =
  'flex size-g6 shrink-0 items-center justify-center rounded-control transition-colors duration-(--duration-fast) ease-standard hover:bg-fill-hover active:bg-fill-active focus-ring'

// Um valor da faixa: rótulo sobre o valor no hero; na linha, o rótulo fica só
// para leitor de tela (o tooltip do item diz o resto).
function TelemetryItem({
  label,
  title,
  stacked,
  children,
}: {
  label: string
  title?: string
  stacked: boolean
  children: ReactNode
}) {
  return (
    <div title={title} className={stacked ? 'flex flex-col gap-g0h' : 'flex items-center'}>
      <dt className={stacked ? 'text-caption text-text-dim' : 'sr-only'}>{label}</dt>
      <dd className={stacked ? 'flex h-g5 items-center text-ui text-text' : 'flex items-center'}>
        {children}
      </dd>
    </div>
  )
}

// Header de cada sessão como faixa de telemetria, só com dados que já existem:
//   hero (painel ≥960px)  status · projeto / repo · frente · relacionadas
//                         Título                     Contexto  Modelo  Atividade  [Chat|Terminal]  ações
//   linha (split)         ● ◆ Projeto · título ✎ ……  ▮▮▯ 41%  Opus 5.5  há 12s  [⇄]  ações
//   linha compacta        ● título ……………………………  ▮▮▯ 41%  [⇄]  …  ações
// Regra de ouro: nenhuma informação se perde — o que sai da vista (label de
// status, tempo relativo, modelo, path do repo, detalhe de contexto) vive em
// tooltip/aria-label. Degrada pela largura REAL do painel (não da janela):
// - ≥960: hero (meta sobre o título grande, rótulo sobre valor);
// - <960: uma linha; <720: modelo e tempo só no tooltip, secundárias no "…";
//   o nome fica sozinho (pasta e "projeto · repo /" vão pro tooltip, renomear e
//   vincular vão pro "…") — na linha estreita o nome vale mais que o contexto;
// - <480: o Chat/Terminal também vai para o "…";
// - narrow: somem telemetria + toggle; ficam dot + nome + "…" + Minus + Power.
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
  const hero = layout.hero && tier !== 'narrow'
  // Abaixo de 720px (narrow incluso) a linha é só do nome: nada reserva espaço
  // invisível ao lado dele (lápis e vincular viviam em opacity-0 até o hover).
  const compactStrip = !hero && layout.secondaryInMenu
  const [moreOpen, setMoreOpen] = useState(false)
  // Vincular pelo "…": o seletor é do SessionFeatureLink, que abre a cada pulso.
  const [featureLinkSignal, setFeatureLinkSignal] = useState(0)
  const motherPin = useHeaderMotherPin(sessionId ?? '')

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  function startRename() {
    setDraft(nameValue)
    setEditing(true)
  }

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
  const modelName = activity?.model ? modelDisplayName(activity.model) : null
  // Reusa o cálculo puro de contexto (mesma fonte do ContextUsageIndicator):
  // tokens.context / limite do modelo → pct. A cor sai do limiar do MeasureBlocks.
  const ctxUsage = contextUsage({ tokens: activity?.tokens, model: activity?.model ?? null })
  const ctxTooltip =
    ctxUsage &&
    ['Janela de contexto', modelName, formatContextUsage(ctxUsage)].filter(Boolean).join(' · ')
  // Mesmo limiar do /compact (>=85%): daqui pra cima a janela está no fim e as
  // duas saídas passam a ser decisão do minuto, não da semana. É AQUI que o
  // usuário olha (o header é a única superfície de contexto que chega à tela),
  // então é aqui que o bastão sai do discreto e ganha realce ao lado do ctx.
  const ctxCritical = (ctxUsage?.pct ?? 0) >= 85
  const live = !exited && tier !== 'narrow'
  // Modelo e tempo só contam onde aparecem: abaixo de 720px sem contexto, a faixa some.
  const inlineExtras = hero || layout.telemetryInline
  const showTelemetry = live && (ctxUsage || (inlineExtras && (modelName || relTime)))
  // Bastão crítico fica na linha: é o "o que fazer" ao lado do ctx quase cheio.
  const batonInline = live && onPassBaton && (!layout.secondaryInMenu || ctxCritical)
  const overflow: MenuItem[] = []
  if (compactStrip) {
    if (canRename) overflow.push({ label: 'Renomear', onClick: startRename })
    if (!feature && sessionId)
      overflow.push({
        label: 'Vincular a uma frente',
        onClick: () => setFeatureLinkSignal((n) => n + 1),
      })
  }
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

  const statusDot = !exited && (
    <span
      role="status"
      title={dotTooltip}
      aria-label={dotTooltip}
      className={`flex shrink-0 items-center gap-g1 ${dot.className}`}
    >
      <span
        className={`block size-g2 rounded-full ${dot.dotClassName} ${dot.pulse ? 'animate-pulse' : ''}`}
      />
      {hero && <span className="text-caption font-medium">{dot.label}</span>}
    </span>
  )

  // Pasta neutra: a cor do projeto já está na barra inset à esquerda do header.
  const projectMark = projectName && (
    <span data-testid="header-project-mark" className="shrink-0 text-text-dim">
      {renderProjectIcon(projectIcon)}
    </span>
  )

  const featureLinkEl = (iconOnly: boolean) =>
    tier !== 'narrow' &&
    (feature || sessionId) && (
      <SessionFeatureLink
        feature={feature}
        sessionId={sessionId}
        repoId={repoId}
        iconOnly={iconOnly}
      />
    )
  const featureLink = featureLinkEl(layout.featureLinkIconOnly)

  const chips = tier !== 'narrow' && sessionId && (
    <ConnectedChips sessionId={sessionId} shrink={layout.chipsShrink} />
  )

  const repoPrefix = repoLabel && repoLabel !== displayTitle ? repoLabel : null
  const titleTooltip = [
    displayTitle,
    compactStrip && [projectName, repoPrefix].filter(Boolean).join(' / '),
    titleHint,
    repoPath && `${repoPath} — clique para copiar`,
  ]
    .filter(Boolean)
    .join('\n')
  const copyRepoPath = () => {
    if (repoPath) void navigator.clipboard.writeText(repoPath)
  }

  // Path saiu da vista: vive no tooltip do nome e o clique segue copiando.
  // Lápis só no hover do header — rename continua acessível sem poluir. Na linha
  // compacta nem o lápis fica: o rename é o "Renomear" do "…".
  const title = editing ? (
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
      className="w-g40 min-w-0 rounded-control border border-border bg-surface-2 px-g1 py-g0h text-ui font-medium outline-none focus:border-accent"
    />
  ) : (
    <>
      <button
        type="button"
        onClick={copyRepoPath}
        title={titleTooltip}
        className={`min-w-0 truncate text-left hover:text-accent ${
          hero ? 'text-headline text-text' : 'text-ui font-medium'
        }`}
      >
        {!hero && !compactStrip && projectName && (
          <>
            <span className="text-text-dim">{projectName}</span>
            <span className="text-border"> · </span>
          </>
        )}
        {!hero && !compactStrip && repoPrefix && (
          <>
            <span className="text-text-dim">{repoPrefix}</span>
            <span className="text-border"> / </span>
          </>
        )}
        {displayTitle}
      </button>
      {!compactStrip && (
        <button
          type="button"
          disabled={!canRename}
          onClick={startRename}
          title={
            canRename
              ? (titleHint ?? 'Renomear sessão')
              : 'Aguarde a sessão ficar ociosa pra renomear'
          }
          aria-label="Renomear sessão"
          className="shrink-0 text-text-dim opacity-0 transition-opacity duration-(--duration-fast) focus-visible:opacity-100 group-hover:opacity-100 enabled:hover:text-accent disabled:cursor-not-allowed"
        >
          <Icon as={Pencil} size={12} />
        </button>
      )}
    </>
  )

  const telemetry = showTelemetry && (
    <dl
      data-testid="header-telemetry"
      className={`flex shrink-0 numeric-tabular ${
        hero ? 'items-start gap-g5' : 'items-center gap-g3 text-caption text-text-dim'
      }`}
    >
      {ctxUsage && (
        <TelemetryItem label="Contexto" title={ctxTooltip ?? undefined} stacked={hero}>
          <MeasureBlocks
            tone="quiet"
            ariaLabel="Contexto"
            percent={ctxUsage.pct}
            value={`${ctxUsage.pct}%`}
          />
        </TelemetryItem>
      )}
      {modelName && inlineExtras && (
        <TelemetryItem label="Modelo" title={activity?.model ?? undefined} stacked={hero}>
          {modelName}
        </TelemetryItem>
      )}
      {relTime && inlineExtras && (
        <TelemetryItem label="Atividade" title={dotTooltip} stacked={hero}>
          {relTime}
        </TelemetryItem>
      )}
    </dl>
  )

  // Bastão: some no narrow junto com o toggle (mesma regra de degradação) e com
  // a sessão encerrada — sem PTY viva não há transcript a destilar. Crítico, fica
  // colado no ctx: acima de 85% os dois formam um par ("acabando" + "o que fazer
  // a respeito"); folgado, é só mais uma ação. O tooltip é o lugar onde a
  // distinção pro /compact é lida, então ele muda com o estado.
  const baton = batonInline && (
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
          ? 'flex h-g6 shrink-0 items-center gap-g1 rounded-control border border-warning bg-warning/15 px-g2 text-caption font-medium text-warning transition-colors duration-(--duration-fast) hover:bg-warning/25 focus-ring'
          : `${ICON_BUTTON} hover:text-accent`
      }
    >
      <Icon as={Flag} size={13} />
      {ctxCritical && <span>bastão</span>}
    </button>
  )

  // Como antes do segmented: a troca de modo vale também para sessão encerrada (o
  // chat lê o transcript), e o "Chat indisponível" fica à vista em qualquer
  // largura fora do narrow, porque não tem item equivalente no "…".
  const modeControl = tier !== 'narrow' && (
    <>
      {onToggleMode && !layout.toggleInMenu && (
        <ModeSegmented mode={mode} onToggleMode={onToggleMode} iconOnly={!hero} />
      )}
      {!onToggleMode && toggleDisabledReason && (
        <span
          data-testid="chat-toggle-disabled"
          title={`Chat — ${toggleDisabledReason}`}
          aria-label={`Chat indisponível: ${toggleDisabledReason}`}
          className={`${ICON_BUTTON} cursor-not-allowed opacity-40 hover:bg-transparent`}
        >
          <Icon as={MessageSquare} size={13} />
        </span>
      )}
    </>
  )

  const actions = (
    <div className="flex shrink-0 items-center gap-g0h text-text-dim">
      {!ctxCritical && baton}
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
          className={`${ICON_BUTTON} enabled:hover:text-accent disabled:cursor-not-allowed disabled:opacity-40`}
        >
          <Icon as={Users} size={13} />
        </button>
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
            className={`${ICON_BUTTON} hover:text-text`}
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
        className={`${ICON_BUTTON} hover:text-text`}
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
        className={`${ICON_BUTTON} hover:text-danger disabled:opacity-40`}
      >
        <Icon as={Power} size={13} />
      </button>
    </div>
  )

  const problems = (
    <>
      {exited &&
        tier !== 'narrow' &&
        (claudeNotFound ? (
          <span className="flex shrink-0 items-center gap-g1 text-caption text-danger">
            <Icon as={AlertCircle} size={13} />
            claude não encontrado
          </span>
        ) : (
          <span className="flex shrink-0 items-center gap-g1 text-caption text-danger">
            <Icon as={Circle} size={9} className="fill-current" />
            encerrada ({exitCode ?? '?'})
          </span>
        ))}
      {error && !claudeNotFound && (
        <span
          className="flex min-w-0 items-center gap-g1 text-caption text-danger"
          title={tier === 'narrow' ? error : undefined}
        >
          <Icon as={AlertCircle} size={13} />
          {tier !== 'narrow' && <span className="truncate">{error}</span>}
        </span>
      )}
    </>
  )

  const right = (
    <div className="flex shrink-0 items-center gap-g3">
      {problems}
      {telemetry}
      {ctxCritical && baton}
      {modeControl}
      {actions}
    </div>
  )

  return (
    <div
      ref={ref}
      data-testid="session-header"
      data-layout={hero ? 'hero' : 'strip'}
      className={`group flex shrink-0 items-center justify-between border-b border-border bg-surface ${
        hero ? 'gap-g4 px-g4 py-g2' : 'h-g8 gap-g3 px-g3'
      }`}
      style={{ boxShadow: `inset 2px 0 0 ${projectColor ?? 'var(--color-accent)'}` }}
    >
      {hero ? (
        <div
          data-testid="header-identity"
          className="flex min-w-0 flex-1 flex-col gap-g0h overflow-hidden"
        >
          <div className="flex min-w-0 items-center gap-g2 text-caption text-text-dim">
            {statusDot}
            {projectMark}
            {(projectName || repoPrefix) && (
              <span className="min-w-0 truncate">
                {[projectName, repoPrefix].filter(Boolean).join(' / ')}
              </span>
            )}
            {featureLink}
            {chips}
          </div>
          <div className="flex min-h-g6 min-w-0 items-center gap-g1">{title}</div>
        </div>
      ) : (
        <div
          data-testid="header-identity"
          className="flex min-w-0 flex-1 items-center gap-g2 overflow-hidden"
        >
          {statusDot}
          {!compactStrip && projectMark}
          {feature && featureLink}
          {title}
          {/* Sem frente, o "vincular" é invisível até o hover: depois do nome e só
              como ícone, ele não abre um vão entre a pasta e o nome. */}
          {!feature && !compactStrip && featureLinkEl(true)}
          {/* Na linha compacta o gatilho é o "…": aqui fica só a âncora do
              seletor, de largura zero e com o gap anulado, sem cortar o painel. */}
          {!feature && compactStrip && sessionId && (
            <div className="-ml-g2 w-0 shrink-0">
              <SessionFeatureLink
                feature={null}
                sessionId={sessionId}
                repoId={repoId}
                hideTrigger
                openSignal={featureLinkSignal}
              />
            </div>
          )}
          {chips}
        </div>
      )}
      {right}
    </div>
  )
}
