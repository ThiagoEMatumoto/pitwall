import '@xterm/xterm/css/xterm.css'

import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { Terminal as Xterm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SearchAddon } from '@xterm/addon-search'
import { ClipboardAddon } from '@xterm/addon-clipboard'
import { WebglAddon } from '@xterm/addon-webgl'
import { gpuApi, handoffsApi, sessionsApi } from '@/lib/ipc'
import { matchCombo, resolveCombo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import { useAppStore, type PaneMode } from '@/store/appStore'
import { exitAction } from './hibernate-exit'
import { showToast } from '@/features/notifications/toast-store'
import { useSession } from './useSession'
import { Composer, type ComposerHandle } from './Composer'
import { ComposerToolbar, type ToolbarActivity } from './ComposerToolbar'
import { SessionHeader } from './SessionHeader'
import { useSessionFeature } from './useSessionFeature'
import { BatonDialog } from './BatonDialog'
import { AdoptSessionDialog } from '@/features/handoffs/AdoptSessionDialog'
import { ChildLinkDialog } from '@/features/handoffs/ChildLinkDialog'
import { endSessionAsked, useIsLinkedChild } from '@/features/handoffs/end-child'
import { useHandoffsStore } from '@/store/handoffsStore'
import type { ChildLinkInfo } from '../../../shared/types/ipc'
import { AgentHud } from './AgentHud'
import { sameActivity } from './status-view'
import { SummaryChip } from './voice/SummaryChip'
import { useAutoSummary } from './voice/useAutoSummary'
import { useSummarizeNow } from './voice/useSummarizeNow'
import { useVoiceRecorder } from './voice/useVoiceRecorder'
import { stopSpeaking } from './voice/useVoiceSpeaker'
import { CodexNativeChat } from './chat/CodexNativeChat'
import { CodexChatView } from './chat/CodexChatView'
import { ChatView, type ChatViewHandle } from './chat/ChatView'
import {
  buildPlanKeys,
  buildQuestionOtherKeys,
  PLAN_KEY_DELAY_MS,
  playKeys,
  QUESTION_KEY_DELAY_MS,
} from './chat/respond-keys'
import { terminalWriteBlockedNotice, type ComposerMenuRoute } from './composer-menu-guard'
import { buildPromptBytes } from './chat/prompt-bytes'
import { MODEL_ALIASES, EFFORT_LEVELS, type ModelAlias, type EffortLevel } from './ModelPill'
import { MODEL_LABELS } from '../../../shared/models'
import { REPLAY_PENDING, replayStep, type ReplayEvent } from './backlog-replay'
import { mergePending, nextPendingApply, type PendingSelection } from './model-queue'
import {
  detectFooterMode,
  footerModeUpdate,
  shouldNotifyModeChange,
} from './permission-mode-parser'
import { permissionModeLabel } from './permission-modes'
import { jumpDecision } from './permission-jump'
import {
  gateMenuByStatus,
  menuFingerprint,
  parseTuiMenuFull,
  type TuiMenu,
} from './tui-menu-parser'
import { readBufferTail } from '../../../shared/tui/read-tail'
import { parseTuiPicker, pickerFingerprint, type TuiPicker } from './tui-picker-parser'
import { readInputBox, type InputBoxState } from '../../../shared/tui/input-draft'
import { parseWithGrowingWindow } from './tui-read-window'
import { modelSupportsXhigh } from './model-context-limits'
import { clearSharedAtlas, registerTerminal } from './terminal-atlas'
import { useTerminalPrefsStore } from '@/lib/terminal-prefs-store'
import { useCrewDockStore } from '@/features/handoffs/crew-dock-store'
import { useProjectsViewStore } from '@/features/session-canvas/projects-view-store'
import { leaseBlocks, useTerminalLease, type TerminalLeaseHost } from './terminal-lease'
import { TERMINAL_FONT_FAMILY } from '@/lib/terminal-font'
import { useFilesStore } from '@/lib/files-store'
import { xtermMinimumContrast, xtermTheme } from '@/lib/themes'
import { getCurrentThemeTokens, onThemeChange } from '@/app/useTheme'
import type {
  GpuStatus,
  LiveSessionInfo,
  PermissionMode,
  Session,
  SessionActivity,
} from '../../../shared/types/ipc'
import { CLAUDE_ONLY_REASON, providerSupports } from '../../../shared/agent-providers'
import { stripQueryReplies } from './terminal-replies'
import { perfCount, perfEnd, perfKeyWrite, perfStart } from '@/lib/perf-probe'
import { useStableCallback } from '@/lib/use-stable-callback'
import { createValueCell, useCellSelector, useCellValue, type ValueCell } from '@/lib/value-cell'
import { preferredSessionTitle } from '../../../shared/session-title'

// Cache módulo-level: o status de GPU é imutável durante o processo (decidido no
// boot do main), então 1 IPC atende todos os panes/remounts.
let gpuStatusPromise: Promise<GpuStatus> | null = null
function getGpuStatus(): Promise<GpuStatus> {
  gpuStatusPromise ??= gpuApi.status()
  return gpuStatusPromise
}

// Espera máxima pela woff2 no gate de open do Terminal — vencido o timeout, abre
// com a fallback e o safety net (document.fonts.ready) re-mede quando ela chegar.
const FONT_LOAD_TIMEOUT_MS = 800

// Cap global de contextos WebGL vivos: o Chromium limita ~16 contextos WebGL por
// processo — estourar derruba o contexto mais antigo (outra pane). Acima do cap
// a pane fica no DOM renderer (v1: sem promoção automática ao liberar slot).
const MAX_WEBGL_INSTANCES = 8
let liveWebglCount = 0

// O que o painel do dockview (props.api) sabe sobre estar à frente no próprio grupo.
export interface PanelVisibility {
  readonly isVisible: boolean
  onDidVisibilityChange(listener: (event: { isVisible: boolean }) => void): { dispose(): void }
}

interface Props {
  session: Session
  // Pane do dockview que hospeda este terminal: identidade durável do rascunho
  // do Composer. Ausente fora das abas (quick look).
  paneId?: string
  // Painel do dockview desta aba. A aba inativa de um grupo fica visibility:hidden,
  // ainda com caixa de layout, e o IntersectionObserver a dá por visível: só o painel
  // sabe. Ausente fora das abas (quick look, peek, mapa), onde vale só o observer.
  panelVisibility?: PanelVisibility
  repoLabel: string
  repoPath: string
  projectName: string
  projectIcon?: string | null
  projectColor?: string | null
  // Display da pane (híbrido): 'terminal' mostra o xterm; 'chat' mostra o ChatView
  // renderizado do transcript com o xterm/PTY vivo por baixo. Default 'terminal'.
  mode?: PaneMode
  // Aba nascida em segundo plano (ActivePane.background): monta sem tomar o teclado.
  background?: boolean
  onToggleMode?: () => void
  // Moldura em volta do terminal. 'full' (default) traz o SessionHeader completo
  // — identidade, rename, minimizar, ENCERRAR. 'bare' omite o header inteiro: é
  // o modo de quem já tem uma moldura própria por fora (o quick look da equipe),
  // e onde encerrar a sessão NÃO deve estar a um clique de distância num fluxo
  // de "só vou dar uma olhada".
  chrome?: 'full' | 'bare'
  // 'dom' nunca liga o WebGL: o terminal no cartão do mapa vive sob o transform
  // de zoom do canvas (o bitmap do WebGL reamostra e borra fora de 1.0; o DOM é
  // re-rasterizado pelo browser) e não deve ocupar um slot do cap nem dividir o
  // atlas de glifos com as panes (ver terminal-atlas.ts).
  renderer?: 'auto' | 'dom'
  // 'compact' (cartão do mapa): só input + Interromper + Enviar; o resto da barra
  // vai pro "⋯". Nove controles em ~500px espremiam o terminal.
  composer?: 'full' | 'compact'
  // Quem é este Terminal na disputa pela PTY (terminal-lease). Ausente = a aba.
  // Com a lease em outro host, o xterm NÃO monta (nem mede, nem manda resize):
  // fica o placeholder "Aberto no mapa" até a lease voltar.
  leaseHost?: TerminalLeaseHost
  // Fonte do xterm fixada por quem monta (o lift do mapa usa 14px). Ausente =
  // a preferência do usuário (Configurações / zoom do terminal).
  fontSize?: number
  // Selo de status de quem monta (modal do mapa): o HUD mostra o mesmo do header.
  hudStatus?: { label: string; color: string }
  onClose: () => void
  onTitleChange?: (title: string) => void
  onReopen?: () => void
  onOpenSettings?: () => void
}

// Casa paths impressos no terminal: absolutos (/...), home (~/...) e relativos
// (./..., ../..., ou sem prefixo). Exige conter `/` (o `\/` no meio garante isso).
const PATH_RE = /(?:~|\.{1,2})?\/[\w./\-+@]+/g
// Pontuação de fim de frase grudada no path não faz parte dele.
const TRAILING = /[.,:;)\]}>'"]+$/

// Resolução simples de path no renderer (sem `path` do node): junta um path
// relativo ao cwd e colapsa segmentos `.`/`..`. Não toca em absolutos/`~`.
function resolvePath(raw: string, cwd: string | null): string | null {
  if (raw.startsWith('/') || raw.startsWith('~')) return raw
  if (!cwd) return null
  const base = cwd.replace(/\/+$/, '')
  const parts = `${base}/${raw}`.split('/')
  const out: string[] = []
  for (const seg of parts) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return '/' + out.join('/')
}

// Últimas `n` linhas do buffer: fonte de texto pra detectar o modo de permissão E
// pra parsear o menu TUI pendente (a TUI desenha pergunta + opções no fundo).
function readTailText(term: Xterm, n = 40): string {
  return readBufferTail(term, n)
}

// Rodapé da TUI (input box / status lines): as últimas linhas do VIEWPORT, pra
// detectar o modo de permissão ATUAL (inclusive 'default', sem indicador) sem
// depender de bytes acumulados do PTY. min(rows, 10) preserva a semântica antiga
// (nunca lê acima do viewport quando o terminal tem menos de 10 rows).
function readFooterText(term: Xterm): string {
  return readTailText(term, Math.min(term.rows, 10))
}

// Leitor do tail para UMA passada de parse: menu e picker pedem as mesmas janelas, e
// cada leitura percorre as linhas do buffer.
function tailReader(term: Xterm): (n: number) => string {
  const read = new Map<number, string>()
  return (n) => {
    const hit = read.get(n)
    if (hit !== undefined) return hit
    const text = readTailText(term, n)
    read.set(n, text)
    return text
  }
}

export function Terminal(props: Props) {
  const owner = useTerminalLease((s) => s.leases[props.session.id])
  const blocked = leaseBlocks(owner, props.leaseHost)
  useCloseOnExitWhileLeased(props.session.id, blocked, props.onClose, props.leaseHost)
  if (blocked) return <LeasedPlaceholder host={props.leaseHost} owner={owner!} />
  if (props.session.codexNative) return <CodexNativeChat key={props.session.id} {...props} />
  return <TerminalHost {...props} />
}

// Com a lease fora, o useSession desta aba não está montado e perde o exit da
// PTY; ao remontar nasceria exited=false e ficaria como pane morta. O toast de
// "Sessão encerrada" é da modal (o Terminal dela viu o exit) — aqui só fecha.
function useCloseOnExitWhileLeased(
  sessionId: string,
  blocked: boolean,
  onClose: () => void,
  leaseHost: TerminalLeaseHost | undefined,
) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (!blocked) return
    return sessionsApi.onExit((e) => {
      if (e.sessionId !== sessionId) return
      if (exitAction(sessionId, leaseHost) !== 'keep') onCloseRef.current()
    })
  }, [sessionId, blocked, leaseHost])
}

// Quem cedeu a PTY: sem xterm montado, nada disputa o resize. Nenhum host puxa a
// lease para si: o botão só tira da frente quem segura, e o xterm remonta aqui
// pelo replay do backlog.
// - Modal segurando (aba ou painel por baixo): "Trazer para cá" fecha a modal.
// - Painel da mãe segurando (só a aba, escondida atrás do mapa): "Abrir aqui" vai
//   para Terminais; o mapa desmonta e solta a lease do painel.
// - Room segurando: sem botão; sair da Room desmonta o centro e solta a lease.
const OWNER_LABEL: Record<TerminalLeaseHost, string> = {
  modal: 'Aberta na janela do mapa',
  dock: 'Aberta no Mapa',
  room: 'Aberta na Room',
}

function leasedDetail(host: TerminalLeaseHost | undefined, owner: TerminalLeaseHost): string {
  if (owner === 'dock') return 'O terminal desta sessão está no painel da mãe, ao lado do mapa.'
  const where = owner === 'room' ? 'na Room' : 'na janela grande'
  if (host === 'dock')
    return `O terminal desta mãe está ${where}. Ele volta para o painel quando ela fechar.`
  if (owner === 'room')
    return 'O terminal desta sessão está no centro da Room. Ele volta para cá quando ela fechar.'
  return 'O terminal desta sessão está na janela do mapa. Ele volta para cá quando ela fechar.'
}

export function LeasedPlaceholder({
  host,
  owner,
}: {
  host: TerminalLeaseHost | undefined
  owner: TerminalLeaseHost
}) {
  const byDock = owner === 'dock'
  return (
    <div
      data-testid="terminal-leased"
      data-owner={owner}
      className="flex h-full flex-col items-center justify-center gap-g3 bg-bg px-g5 text-center"
    >
      <span className="text-label text-text">{OWNER_LABEL[owner]}</span>
      <span className="max-w-sm text-caption text-text-dim">{leasedDetail(host, owner)}</span>
      {owner !== 'room' && (
        <button
          type="button"
          data-testid={byDock ? 'terminal-leased-open-here' : 'terminal-leased-bring-back'}
          onClick={() =>
            byDock
              ? useProjectsViewStore.getState().setView('terminals')
              : useCrewDockStore.getState().closePeek({ restoreFocus: false })
          }
          className="rounded-control border border-border px-g3 py-g1 text-caption text-text transition hover:border-accent hover:text-accent"
        >
          {byDock ? 'Abrir aqui' : 'Trazer para cá'}
        </button>
      )}
    </div>
  )
}

function TerminalHost({
  session,
  paneId,
  panelVisibility,
  repoLabel,
  repoPath,
  projectName,
  projectIcon,
  projectColor,
  mode: requestedMode = 'terminal',
  background = false,
  onToggleMode,
  chrome = 'full',
  renderer = 'auto',
  composer = 'full',
  fontSize: fontSizeOverride,
  hudStatus,
  onClose,
  onTitleChange,
  onReopen,
  onOpenSettings,
  leaseHost,
}: Props) {
  perfCount('TerminalHost')
  // A leitura do chat é independente do suporte aos menus da TUI do Claude.
  const caps = providerSupports(session.provider)
  const mode: PaneMode = caps.chatView ? requestedMode : 'terminal'
  const { exited, exitCode, error, write: writePty, resize, setDataHandler } = useSession(session.id)
  const legacyChat = mode === 'chat' && session.provider === 'codex'
  // A hidden Codex TUI may be asking for permission. Guard even callbacks
  // installed once by xterm so a mode change cannot submit that prompt.
  const write = useStableCallback((data: string) =>
    legacyChat ? Promise.resolve() : writePty(data),
  )
  const linkedChild = useIsLinkedChild(session.id)
  const hostRef = useRef<HTMLDivElement>(null)
  const xtermRef = useRef<Xterm | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const prefFontSize = useTerminalPrefsStore((s) => s.fontSize)
  const fontSize = fontSizeOverride ?? prefFontSize
  // A criação do xterm lê o tamanho por ref (o mount effect só depende do id).
  const fontSizeRef = useRef(fontSize)
  fontSizeRef.current = fontSize
  const scrollback = useTerminalPrefsStore((s) => s.scrollback)
  // Heurístico de "claude não encontrado": registramos se algum byte chegou do PTY.
  // Se o processo saiu rápido com código != 0 e nunca emitiu nada, provavelmente o
  // comando não foi resolvido (ENOENT) em vez de uma sessão de verdade ter morrido.
  const gotDataRef = useRef(false)
  // Instante do exit, pra medir quanto tempo a sessão viveu (heurístico abaixo).
  const exitAtRef = useRef<number | null>(null)
  // Detecção do modo de permissão: lemos o rodapé REAL renderizado no xterm (detectFooterMode),
  // não bytes acumulados — assim 'default' (sem indicador) é detectável e indicadores velhos não
  // grudam. permTimerRef = debounce; statusRef gateia (não lê durante 'working': rodapé escondido).
  const permTimerRef = useRef<number | null>(null)
  const statusRef = useRef<SessionActivity['status'] | undefined>(undefined)
  // Timer do "pular até o modo alvo" (loop em selectPermission que lê o rodapé do xterm
  // após cada Shift+Tab). Permite cancelar um jump em voo. null = nenhum em curso.
  const jumpTimerRef = useRef<number | null>(null)
  // Último currentMode visto pelo effect de notificação (banner efêmero de transição,
  // ver useEffect abaixo). null = ainda sem baseline (mount ou 1ª detecção real) —
  // shouldNotifyModeChange usa isso pra nunca notificar no carregamento inicial.
  const prevModeForToastRef = useRef<PermissionMode | null>(null)

  const [title, setTitle] = useState<string | null>(null)
  // Origem do título: 'manual' (rename do usuário) nunca é sobrescrito pelo
  // name automático do CC. Local pra refletir o rename na hora, sem refetch.
  const [titleSource, setTitleSource] = useState<Session['titleSource']>(null)
  const [menu, setMenu] = useState<{
    x: number
    y: number
    hasSelection: boolean
  } | null>(null)
  // Activity numa célula, não em estado: lastText/lastActivityAt/tokens mudam a cada
  // evento (~3/s por sessão) e re-renderizariam o host inteiro. O host assina só os
  // recortes que lê; header e HUD, que mostram o resto, assinam a célula (Live*).
  const [activityCell] = useState(() => createValueCell<SessionActivity | null>(null))
  const activityStatus = useCellSelector(activityCell, (a) => a?.status)
  const activityName = useCellSelector(activityCell, (a) => a?.name ?? null)
  const activityModel = useCellSelector(activityCell, (a) => a?.model ?? null)
  const hasSubagents = useCellSelector(activityCell, (a) => (a?.subagents?.length ?? 0) > 0)
  // Modo de permissão ativo (lido do rodapé do xterm via detectFooterMode).
  const [currentMode, setCurrentMode] = useState<PermissionMode | null>(null)
  // Menu TUI pendente (AskUserQuestion/aprovação de plano) parseado do tail do
  // buffer do xterm — a fonte do card clicável no modo chat. Só existe com a
  // sessão em 'waiting'; null = sem menu íntegro (fail-closed no parser).
  const [pendingTuiMenu, setPendingTuiMenu] = useState<TuiMenu | null>(null)
  // Picker de /model, /theme, /config ou busca de histórico (Ctrl+R) — Fase 2,
  // parseado em paralelo ao menu TUI (família de tela diferente, sem gate de
  // status: é UI local do CLI, sempre segura de mostrar quando o parse bate).
  const [pendingTuiPicker, setPendingTuiPicker] = useState<TuiPicker | null>(null)
  // Texto que ficou na caixa de input da CLI (Ctrl+R preenchido, rewind restaurado): o
  // chat mostra e o Composer não concatena nele.
  const [cliDraft, setCliDraft] = useState<string | null>(null)
  // Esforço ativo e ultracode são rastreados localmente — não há campo no transcript
  // pra eles. Refletem o último valor que ESTE app injetou (null = ainda não definido).
  const [activeEffort, setActiveEffort] = useState<EffortLevel | null>(null)
  const [ultracodeActive, setUltracodeActive] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [batonOpen, setBatonOpen] = useState(false)
  const [adoptOpen, setAdoptOpen] = useState(false)
  // Feature desta sessão (chip de volta pro dossiê); null quando não há vínculo.
  const sessionFeature = useSessionFeature(session.id)
  // Adotável = tem transcript no disco (mesmo gate do main). Sem ele, relançar
  // por --resume jogaria a conversa fora — então a ação aparece desabilitada
  // com o motivo, em vez de sumir sem explicar.
  const [hasTranscript, setHasTranscript] = useState(false)
  // Vínculo de filha na régua ÚNICA do main (childLinkState, a mesma do adopt):
  // decide se o botão adota, re-vincula ou abre trocar mãe/desvincular. Relido a
  // cada mudança na lista de handoffs (handoff:updated).
  const handoffsVersion = useHandoffsStore((s) => s.handoffs)
  const [childLink, setChildLink] = useState<ChildLinkInfo | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  useEffect(() => {
    let alive = true
    void handoffsApi
      .childLink(session.id)
      .then((info) => alive && setChildLink(info))
      .catch(() => alive && setChildLink(null))
    return () => {
      alive = false
    }
  }, [session.id, handoffsVersion])
  const linkState = childLink?.state ?? 'none'
  // Foi filha de um handoff encerrado (done/failed): a árvore ainda a aninha sob a
  // mãe, então o botão abre o diálogo de vínculo (com "Desvincular"), não a adoção.
  const endedLink = linkState === 'none' && !!childLink?.handoff
  const composerRef = useRef<ComposerHandle>(null)
  const chatViewRef = useRef<ChatViewHandle>(null)
  // WebGL addon vivo deste mount (null = DOM renderer). Ref (não var local do
  // effect) pra outros effects (heal em resume/focus, crash de GPU) alcançarem.
  const webglRef = useRef<WebglAddon | null>(null)
  // Contexto WebGL já morreu neste mount? Nunca recriar (padrão VS Code): um
  // driver que perdeu contexto tende a perder de novo — DOM renderer até remount.
  const webglFailedRef = useRef(false)
  // Guards de attach lidos dentro de callbacks/async: modo atual da pane e
  // visibilidade da pane (IntersectionObserver + painel do dockview, no mount effect).
  const modeRef = useRef(mode)
  modeRef.current = mode
  const rendererRef = useRef(renderer)
  rendererRef.current = renderer
  const visibleRef = useRef(true)
  // O mesmo dado em estado, só pro que precisa re-renderizar com ele (pausa do chat).
  const [paneVisible, setPaneVisible] = useState(true)
  // Lido pelo scan da volta, que roda de dentro do mount effect.
  const exitedRef = useRef(exited)
  exitedRef.current = exited

  // Dispose do WebGL vivo (se houver): devolve ao DOM renderer, repinta a tela
  // toda (remove restos do atlas) e libera o slot do cap global.
  function detachWebgl() {
    const addon = webglRef.current
    if (!addon) return
    webglRef.current = null
    addon.dispose()
    liveWebglCount = Math.max(0, liveWebglCount - 1)
    const term = xtermRef.current
    term?.refresh(0, term.rows - 1)
  }

  // Ativa o renderer WebGL no term JÁ aberto, com todos os guards: GPU ligada,
  // mount não marcado como failed, pane em modo terminal, host visível e slot
  // livre no cap global. Async (status de GPU) — os guards re-checam após o await.
  function attachWebgl() {
    const term = xtermRef.current
    if (!term || !term.element) return // exige term.open() já feito
    if (webglRef.current || webglFailedRef.current) return
    if (rendererRef.current === 'dom') return
    if (modeRef.current === 'chat' || !visibleRef.current) return
    if (liveWebglCount >= MAX_WEBGL_INSTANCES) return
    void getGpuStatus().then((status) => {
      if (status.hwAccelDisabled) return
      // Re-checa: o mount pode ter morrido (StrictMode/unmount), outro caminho
      // pode ter attachado, o modo/visibilidade/cap podem ter mudado no meio.
      if (xtermRef.current !== term) return
      if (webglRef.current || webglFailedRef.current) return
      if (modeRef.current === 'chat' || !visibleRef.current) return
      if (liveWebglCount >= MAX_WEBGL_INSTANCES) return
      try {
        const addon = new WebglAddon()
        addon.onContextLoss(() => {
          // Perda de contexto (driver reset/GPU suspensa): dispose devolve ao DOM
          // e o refresh repinta a tela inteira — sem ele ficam os fragmentos do
          // atlas corrompido. Marca o mount como failed: nunca recriar WebGL aqui.
          webglFailedRef.current = true
          detachWebgl()
          console.warn('[terminal] WebGL context lost — fallback DOM renderer', ccSessionId)
        })
        term.loadAddon(addon)
        webglRef.current = addon
        liveWebglCount += 1
        term.refresh(0, term.rows - 1)
      } catch (err) {
        console.warn('[terminal] WebGL indisponível, seguindo com DOM renderer:', err)
      }
    })
  }

  // cwd da sessão pra resolver paths relativos clicados no terminal. É o path do
  // repo do pane; vazio em sessões avulsas (aí só linkamos absolutos/`~`). Ref pra
  // o link provider ler o valor atual sem recriar o xterm.
  const cwdRef = useRef(repoPath)
  cwdRef.current = repoPath

  // Parse fresco do menu TUI direto do buffer (também exposto ao ChatView como
  // guard de clique — re-parse imediatamente antes de digitar). A janela cresce
  // só quando 40 linhas não bastam: menus altos (preview/wrap) ficavam cortados
  // e o parser fail-closava, empurrando o usuário pro terminal.
  function readTuiMenuFrom(t: Xterm, tail = tailReader(t)): TuiMenu | null {
    if (!caps.tuiMenus) return null
    return parseTuiMenuFull(tail, t.buffer.active.length)
  }
  function readTuiMenu(): TuiMenu | null {
    const t = xtermRef.current
    return t ? readTuiMenuFrom(t) : null
  }

  // Aplica um parse novo preservando a referência quando o menu não mudou
  // (fingerprint igual) — evita re-render/reset do card a cada burst do PTY.
  function applyTuiMenu(menu: TuiMenu | null) {
    setPendingTuiMenu((prev) =>
      prev && menu && menuFingerprint(prev) === menuFingerprint(menu) ? prev : menu,
    )
  }

  // Parse fresco do picker (/model, /theme, /config, Ctrl+R) direto do
  // buffer — mesmo papel de readTuiMenu, exposto ao ChatView como guard. Mesma
  // janela adaptativa: a lista do /config e o preview do /theme passam de 40
  // linhas com facilidade.
  function readTuiPickerFrom(t: Xterm, tail = tailReader(t)): TuiPicker | null {
    if (!caps.tuiMenus) return null
    return parseWithGrowingWindow(tail, parseTuiPicker, t.buffer.active.length)
  }
  function readTuiPicker(): TuiPicker | null {
    const t = xtermRef.current
    return t ? readTuiPickerFrom(t) : null
  }

  function readCliInputFrom(t: Xterm): InputBoxState {
    if (!caps.tuiMenus) return { prompt: false, draft: null }
    return readInputBox(t)
  }
  function readCliInput(): InputBoxState {
    const t = xtermRef.current
    return t ? readCliInputFrom(t) : { prompt: false, draft: null }
  }
  const readCliDraft = () => readCliInput().draft

  function applyTuiPicker(picker: TuiPicker | null) {
    setPendingTuiPicker((prev) =>
      prev && picker && pickerFingerprint(prev) === pickerFingerprint(picker) ? prev : picker,
    )
  }

  // Uma passada de leitura da tela: menu, picker, rascunho da CLI e modo de permissão.
  // gateMenuByStatus decide por status × kind: 'waiting' aceita qualquer menu;
  // 'starting'/'idle' (pré-transcript) só permission/trust; outros status limpam (null).
  // O rodapé não é lido durante 'working'/'starting' (input box fora da tela).
  function scanTui(t: Xterm) {
    const parseStart = perfStart()
    const tail = tailReader(t)
    const menuOnScreen = readTuiMenuFrom(t, tail)
    applyTuiMenu(gateMenuByStatus(menuOnScreen, statusRef.current))
    applyTuiPicker(readTuiPickerFrom(t, tail))
    setCliDraft(readCliInputFrom(t).draft)
    if (statusRef.current !== 'working' && statusRef.current !== 'starting') {
      const mode = footerModeUpdate(readFooterText(t), menuOnScreen != null)
      if (mode) setCurrentMode(mode)
    }
    perfEnd('tui-parse', parseStart)
  }

  // Menu TUI: parse na TRANSIÇÃO de status. Entrou num status elegível → tenta
  // parsear o que já está desenhado (o debounce do PTY cobre desenhos
  // posteriores); status inelegível → gate devolve null e limpa. 'waiting'
  // aceita qualquer kind; 'starting'/'idle' (pré-transcript, ex.: trust prompt
  // antes do 1º flush do JSONL) só permission/trust — ver gateMenuByStatus.
  useEffect(() => {
    if (exited) {
      setPendingTuiMenu(null)
      setPendingTuiPicker(null)
      return
    }
    // Pane oculta não parseia: o scan da volta (syncVisibility) cobre.
    if (!visibleRef.current) return
    applyTuiMenu(gateMenuByStatus(readTuiMenu(), activityStatus))
    applyTuiPicker(readTuiPicker())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityStatus, exited])

  useEffect(() => {
    setTitle(session.title ?? null)
    setTitleSource(session.titleSource ?? null)
  }, [session.title, session.titleSource])

  // O ccSessionId é o próprio session.id (ver sessions:spawn no main).
  const ccSessionId = session.ccSessionId ?? null

  // Os três controles de voz moram AQUI, acima do rodapé, porque agora têm dois
  // acionadores: o botão da barra e o atalho de teclado (handler no root da pane).
  // Ancorar o estado no dono da pane é o que faz os dois compartilharem o MESMO
  // "Gravando…"/"Resumindo…" — e o que mantém uma gravação/resumo em voo quando a
  // barra desmonta (dock recolhido, controle migrando pro "⋯").
  const dictation = useVoiceRecorder((text) => composerRef.current?.appendText(text))
  const summarize = useSummarizeNow(ccSessionId)
  const autoSummary = useAutoSummary(ccSessionId)

  // A palette não pode ligar o mic: o MediaRecorder vive no renderer desta pane.
  // Ela dispara o evento e cada Terminal filtra pelo próprio ccSessionId.
  const toggleDictation = dictation.toggle
  useEffect(() => {
    if (!ccSessionId) return
    const onDictate = (e: Event) => {
      const detail = (e as CustomEvent<{ ccSessionId?: string }>).detail
      if (detail?.ccSessionId === ccSessionId) toggleDictation()
    }
    window.addEventListener('cm:voice-dictate', onDictate)
    return () => window.removeEventListener('cm:voice-dictate', onDictate)
  }, [ccSessionId, toggleDictation])

  useEffect(() => {
    if (!ccSessionId || exited) return
    void sessionsApi.watchActivity(ccSessionId)
    const off = sessionsApi.onActivity((a) => {
      if (a.ccSessionId === ccSessionId) {
        activityCell.set((prev) => (prev && sameActivity(prev, a) ? prev : a))
        statusRef.current = a.status
      }
    })
    return () => {
      off()
      void sessionsApi.unwatchActivity(ccSessionId)
    }
  }, [ccSessionId, exited, activityCell])

  // Codex não tem ccSessionId nem watch per-sessão: o status vem da PTY pelo
  // batch global, já mesclado no liveSessions. Sem isto o HUD ficava em "Iniciando".
  // Assinatura fora do render: o item muda a cada tick do stream e só a célula precisa dele.
  const nativeTranscript = caps.nativeTranscript
  useEffect(() => {
    if (nativeTranscript || exited) return
    let last: LiveSessionInfo | null = null
    const sync = () => {
      const live = useAppStore.getState().liveSessions.find((x) => x.id === session.id) ?? null
      if (live === last) return
      last = live
      if (!live) return
      const next: SessionActivity = {
        ccSessionId: live.ccSessionId,
        status: live.status,
        name: null,
        title: null,
        lastText: null,
        lastActivityAt: live.lastActivityAt,
        model: null,
      }
      activityCell.set((prev) => (prev && sameActivity(prev, next) ? prev : next))
      statusRef.current = live.status
    }
    sync()
    return useAppStore.subscribe(sync)
  }, [nativeTranscript, session.id, exited, activityCell])

  // Título de exibição da sessão não-filha (sessions.auto_title), atualizado ao
  // vivo pelo session:auto-titled no liveSessions. O main nunca grava em filha.
  const autoTitle = useAppStore(
    (s) => s.liveSessions.find((x) => x.id === session.id)?.autoTitle ?? null,
  )

  // Precedência do nome em destaque: rename MANUAL do usuário > auto-título >
  // name automático do CC (live, o `-n`) > rename salvo no DB > label do repo.
  // Uma vez manual, nada automático reescreve o displayTitle.
  const manualTitle = titleSource === 'manual' ? title : null
  const ownTitle = preferredSessionTitle({ manualTitle, autoTitle })
  const isAutoTitle = ownTitle != null && manualTitle == null
  const displayTitle = ownTitle ?? activityName ?? title ?? repoLabel
  // A sessão tem nome próprio (não é só o fallback pro label da pasta)? Só então o
  // título é exibido no header — a aba do dockview já mostra o nome da sessão, então
  // sem nome custom o header mostra só o projeto + path (evita o nome repetido).
  // Rename manual conta como nomeada mesmo que coincida com o label do repo.
  const isNamed =
    ownTitle != null || ((activityName ?? title) != null && (activityName ?? title) !== repoLabel)

  // Reflete o nome legível na aba do dockview. Ref pra callback evita re-disparar
  // quando o wrapper recria onTitleChange a cada render (dep só no displayTitle).
  const onTitleChangeRef = useRef(onTitleChange)
  onTitleChangeRef.current = onTitleChange
  useEffect(() => {
    onTitleChangeRef.current?.(displayTitle)
  }, [displayTitle])

  // Só dá pra injetar /rename quando o claude está no prompt; em 'working' ele
  // está ocupado e a injeção concatenaria no meio de um comando/output.
  const canRename = activityStatus !== 'working'

  // Troca de modelo/esforço é mais restrita que o rename: só em 'idle'. Em
  // 'waiting' pode haver um prompt de permissão aberto — injetar texto ali
  // responderia o prompt errado.
  const canSwitchModel = !exited && activityStatus === 'idle'

  // O modelo ativo suporta xhigh? Gate do 'ultracode' no menu do EffortPill
  // (opus/sonnet sim, haiku não; modelo ainda desconhecido → false).
  const xhighCapable = modelSupportsXhigh(activityModel)

  // Injeção sanitizada: os valores vêm EXCLUSIVAMENTE das whitelists literais
  // do ModelPill — nunca texto livre. \x15 (Ctrl+U) limpa a linha do prompt
  // antes, pra não concatenar com algo já digitado (mesmo padrão do /rename).
  // Ponto único de injeção de /model (troca imediata e flush da fila de
  // pendências abaixo passam por aqui) — o toast dispara pros dois casos.
  function injectModel(alias: ModelAlias) {
    if (!MODEL_ALIASES.includes(alias)) return
    write('\x15/model ' + alias + '\r')
    showToast({
      title: `Trocando para ${MODEL_LABELS[alias]}`,
      body: 'A troca de modelo pode disparar um /compact automático da conversa.',
    })
  }
  function injectEffort(level: EffortLevel) {
    if (EFFORT_LEVELS.includes(level)) write('\x15/effort ' + level + '\r')
  }
  // 'ultracode' é um comando literal (não interpola texto livre) — mesmo padrão de
  // \x15 (Ctrl+U) pra limpar a linha antes. Exige modelo xhigh-capable (gate no menu).
  function injectUltracode() {
    write('\x15/effort ultracode\r')
  }

  // Troca enfileirada enquanto a sessão está ocupada; aplicada no próximo idle.
  const [pending, setPending] = useState<PendingSelection>({})
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const prevStatusRef = useRef<SessionActivity['status'] | null>(null)

  // Em idle injeta direto; ocupada, enfileira (última troca de cada tipo vence).
  function selectModel(alias: ModelAlias) {
    if (!MODEL_ALIASES.includes(alias)) return
    if (canSwitchModel) injectModel(alias)
    else setPending((p) => mergePending(p, { model: alias }))
  }
  // Cobre os níveis de --effort e o pseudo-nível nativo 'ultracode'. São mutuamente
  // exclusivos: escolher um nível numérico desliga o ultracode e vice-versa. Em idle
  // injeta direto; ocupada, enfileira (aplicado no próximo idle pelo flush abaixo).
  function selectEffort(level: EffortLevel | 'ultracode') {
    if (level === 'ultracode') {
      if (canSwitchModel) {
        injectUltracode()
        setUltracodeActive(true)
      } else {
        setPending((p) => mergePending(p, { effort: undefined, ultracode: true }))
      }
      return
    }
    if (!EFFORT_LEVELS.includes(level)) return
    if (canSwitchModel) {
      injectEffort(level)
      setActiveEffort(level)
      setUltracodeActive(false)
    } else {
      setPending((p) => mergePending(p, { effort: level, ultracode: false }))
    }
  }

  // Flush da fila na transição → idle (único estado seguro p/ injetar), uma vez.
  // Lê a pendência via ref pra não re-rodar quando ela muda — só na troca de status.
  useEffect(() => {
    const prev = prevStatusRef.current
    const current = activityStatus ?? null
    prevStatusRef.current = current
    if (exited) return
    const { apply, pending: rest } = nextPendingApply(prev, current, pendingRef.current)
    if (!apply) return
    if (apply.model) injectModel(apply.model)
    if (apply.effort) {
      injectEffort(apply.effort)
      setActiveEffort(apply.effort)
      setUltracodeActive(false)
    }
    if (apply.ultracode) {
      injectUltracode()
      setUltracodeActive(true)
    }
    setPending(rest)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityStatus, exited])

  // Seleção DIRETA de modo de permissão: a CLI só cicla (Shift+Tab), sem set-exato. "Pulamos"
  // mandando Shift+Tab e, APÓS cada um, lendo o modo do rodapé REAL renderizado no buffer do
  // xterm (detectFooterMode: sem indicador = 'default'). Robusto a cruzar/parar no 'default'
  // (que o parser-sobre-stream não enxerga). Trava pelo helper puro jumpDecision (max passos +
  // voltou ao início = alvo inalcançável). Atualiza o pill a cada passo. jumpTimerRef cancela
  // um jump em voo (clique novo / unmount).
  function selectPermission(target: PermissionMode) {
    if (jumpTimerRef.current != null) {
      clearTimeout(jumpTimerRef.current)
      jumpTimerRef.current = null
    }
    const term = xtermRef.current
    if (!term || blockPermissionWrite()) return
    const start = detectFooterMode(readFooterText(term))
    if (start === target) return
    let steps = 0
    write('\x1b[Z')
    const tick = () => {
      const t = xtermRef.current
      if (!t) return
      if (blockPermissionWrite()) {
        jumpTimerRef.current = null
        return
      }
      steps += 1
      const cur = detectFooterMode(readFooterText(t))
      setCurrentMode(cur)
      if (jumpDecision(cur, target, start, steps) !== 'step') {
        jumpTimerRef.current = null
        return
      }
      write('\x1b[Z')
      jumpTimerRef.current = window.setTimeout(tick, 140)
    }
    jumpTimerRef.current = window.setTimeout(tick, 140)
  }

  function blockPermissionWrite(): boolean {
    const notice = terminalWriteBlockedNotice(readTuiMenu(), 'permission')
    if (notice) showToast({ title: 'Modo de permissão não trocado', body: notice })
    return notice != null
  }

  // Cancela os timers de permissão (jump + debounce do tracking) ao desmontar.
  useEffect(() => {
    return () => {
      if (jumpTimerRef.current != null) clearTimeout(jumpTimerRef.current)
      if (permTimerRef.current != null) clearTimeout(permTimerRef.current)
    }
  }, [])

  // Banner efêmero de transição de permission-mode: o VALOR atual já é sempre visível
  // (PermissionPill/ComposerToolbar), este effect só reage à MUDANÇA. shouldNotifyModeChange
  // suprime mount e a 1ª detecção real (baseline) — só dispara em transições subsequentes de
  // fato (ex.: usuário cicla via Shift+Tab, ou a CLI muda de modo sozinha).
  useEffect(() => {
    if (currentMode != null && shouldNotifyModeChange(prevModeForToastRef.current, currentMode)) {
      showToast({
        title: `Modo alterado para ${permissionModeLabel(currentMode)}`,
      })
    }
    prevModeForToastRef.current = currentMode
  }, [currentMode])

  // Saiu em < 3s do start, com código != 0 e sem nunca ter emitido bytes →
  // tratamos como "claude não encontrado". Não é detecção perfeita, mas evita o
  // críptico "exited (127)" pro caso mais comum (comando não instalado / errado).
  if (exited && exitAtRef.current === null) exitAtRef.current = Date.now()
  const claudeNotFound =
    exited &&
    exitCode !== 0 &&
    !gotDataRef.current &&
    (exitAtRef.current ?? Date.now()) - session.startedAt < 3000

  // Sessão saindo esconde o SummaryChip (render condicional em !exited) — o
  // áudio em curso perderia o único ⏹ visível; para junto.
  useEffect(() => {
    if (exited) stopSpeaking()
  }, [exited])

  // Sessão encerrada não fica como pane morta: toast dismissível + auto-close
  // (o histórico vive no filtro "Encerradas" do seletor de sessões). Exceção:
  // claude não encontrado — mantém o banner com o CTA de Configurações.
  const autoClosedRef = useRef(false)
  useEffect(() => {
    if (!exited || claudeNotFound || autoClosedRef.current) return
    autoClosedRef.current = true
    const action = exitAction(session.id, leaseHost)
    if (action !== 'toast-and-close') {
      if (action === 'close') onClose()
      return
    }
    showToast({
      title: 'Sessão encerrada',
      body: `${displayTitle}${exitCode != null && exitCode !== 0 ? ` (código ${exitCode})` : ''} — retome pelo seletor de sessões, em Encerradas.`,
    })
    onClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exited, claudeNotFound])

  function copySelection() {
    const sel = xtermRef.current?.getSelection()
    if (sel) void navigator.clipboard.writeText(sel)
  }

  // Compose box → PTY direto, sem tocar o xterm. O input é desacoplado do terminal:
  // buildPromptBytes normaliza as quebras de linha e envolve em bracketed-paste
  // (quando o TUI tem o modo ativo) pra preservar multilinha sem auto-submeter;
  // write() manda direto pro PTY. O xterm fica display-only permanente. sendPrompt
  // adiciona o \r final que submete.
  // Resolvem só quando o PTY aceitou as escritas: o Composer limpa o rascunho
  // durável depois disso, nunca antes.
  async function insertPrompt(text: string): Promise<void> {
    if (legacyChat) throw new Error('Codex terminal hidden')
    const bracketed = xtermRef.current?.modes.bracketedPasteMode ?? true
    await write(buildPromptBytes(text, bracketed))
  }
  async function sendPrompt(text: string): Promise<void> {
    await insertPrompt(text)
    if (session.provider === 'codex' && modeRef.current === 'chat') {
      throw new Error('Codex terminal hidden')
    }
    await write('\r')
    // Eco otimista: em modo chat, a bolha do usuário aparece na hora; o ChatView
    // a reconcilia quando o transcript de disco alcança (ver chat-logic).
    if (mode === 'chat') chatViewRef.current?.pushEcho(text)
  }

  // Texto do composer com um menu aberto vira a resposta que o menu aceita (guarda
  // do Composer): feedback do plano ou Other da pergunta. Sem eco: não é um turno
  // do usuário no JSONL, e sim o tool_result do menu.
  // Uma resposta por vez no PTY: card e composer calculam as setas do cursor lido na
  // hora, e duas sequências tocando juntas somariam as setas uma da outra.
  const respondingRef = useRef(false)
  async function playResponse(keys: string[], delayMs?: number): Promise<boolean> {
    if (respondingRef.current) return false
    respondingRef.current = true
    try {
      await playKeys(keys, write, delayMs)
      return true
    } finally {
      respondingRef.current = false
    }
  }

  async function answerMenu(
    menu: TuiMenu,
    route: Extract<ComposerMenuRoute, { kind: 'plan-feedback' | 'question-other' }>,
    text: string,
  ): Promise<void> {
    const keys =
      route.kind === 'plan-feedback'
        ? buildPlanKeys(menu, 'feedback', text)
        : buildQuestionOtherKeys(menu, route.optionIndex, text)
    if (keys.length === 0) throw new Error(`o menu não aceita este texto (${route.kind})`)
    const delay =
      route.kind === 'plan-feedback'
        ? PLAN_KEY_DELAY_MS
        : route.multi
          ? QUESTION_KEY_DELAY_MS
          : undefined
    if (!(await playResponse(keys, delay)))
      throw new Error('outra resposta ainda está sendo digitada no menu')
  }

  // Chamado pelo SessionHeader ao commitar um rename (Enter/blur no input com
  // valor não-vazio). Cache no nosso DB (Fase 4/listagem) — a exibição prioriza
  // activity.name; fonte de verdade do nome é o próprio claude via /rename.
  // \x15 (Ctrl+U) limpa a linha atual do prompt pra não concatenar com algo que
  // o usuário digitou.
  function commitRename(next: string) {
    // Otimista: reflete o novo título e a origem manual na hora (o DB é a fonte
    // de verdade via sessions:rename, que também marca title_source='manual').
    setTitle(next)
    setTitleSource('manual')
    void sessionsApi.rename(session.id, next)
    if (!canRename || session.provider === 'codex') return
    const notice = terminalWriteBlockedNotice(readTuiMenu(), 'rename')
    if (notice) showToast({ title: 'Sessão renomeada', body: notice })
    else write('\x15/rename ' + next + '\r')
  }

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const term = new Xterm({
      // Tema derivado dos tokens do app (Ember reproduz o antigo hardcoded).
      theme: xtermTheme(getCurrentThemeTokens()),
      minimumContrastRatio: xtermMinimumContrast(getCurrentThemeTokens()),
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: fontSizeRef.current,
      scrollback: useTerminalPrefsStore.getState().scrollback,
      // Nitidez: sem espaçamento fracionário entre células, glifos de box-drawing
      // desenhados pelo próprio xterm (bordas de TUI contínuas) e re-escala de
      // glifos que estouram a célula (powerline/nerd font não recortam).
      letterSpacing: 0,
      customGlyphs: true,
      rescaleOverlappingGlyphs: true,
      cursorBlink: true,
      allowProposedApi: true,
      // O xterm é INTERATIVO: digitar aqui flui via onData→write (abaixo) direto pro PTY.
      // O Composer é um input ADITIVO/opcional que também escreve no PTY (texto via
      // insertPrompt em bracketed-paste; teclas de controle via onForwardKey quando vazio)
      // — útil pra prompt multilinha, mas não é o único input.
      disableStdin: false,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon())
    const search = new SearchAddon()
    term.loadAddon(search)
    searchRef.current = search
    term.loadAddon(new ClipboardAddon())

    // Linkifica PATHS de arquivo impressos no terminal → abre no painel de arquivos
    // (o WebLinksAddon acima cuida de URLs http, que continuam abrindo externamente).
    // Barato por design: só regex no texto da linha; nenhum I/O em provideLinks (o
    // I/O — ler o arquivo — só acontece no activate via openPath).
    const linkProvider = term.registerLinkProvider({
      provideLinks(lineNumber, cb) {
        const line = term.buffer.active.getLine(lineNumber - 1)
        const text = line?.translateToString(true)
        if (!text) return cb(undefined)
        const links: import('@xterm/xterm').ILink[] = []
        PATH_RE.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = PATH_RE.exec(text)) !== null) {
          let matched = m[0]
          const trimmed = matched.replace(TRAILING, '')
          if (trimmed.length < 2) continue // só "/" ou similar — ignora
          matched = trimmed
          const startX = m.index + 1 // coords do xterm são 1-based
          const endX = m.index + matched.length + 1
          const cwd = cwdRef.current || null
          const resolved = resolvePath(matched, cwd)
          if (!resolved) continue // relativo sem cwd disponível — não linka
          links.push({
            range: {
              start: { x: startX, y: lineNumber },
              end: { x: endX, y: lineNumber },
            },
            text: matched,
            decorations: { underline: true, pointerCursor: true },
            activate() {
              void useFilesStore.getState().openPath(resolved)
            },
          })
        }
        cb(links.length ? links : undefined)
      },
    })

    xtermRef.current = term
    fitRef.current = fit
    // O atlas de glifos do WebGL é compartilhado entre panes: quem limpa precisa
    // repintar todas as vivas (ver terminal-atlas.ts).
    const unregisterAtlas = registerTerminal(term)

    // Gate do open: espera a JetBrains Mono (bounded) pra medição de célula e o
    // atlas de glifos nascerem com a fonte certa — sem isso o grid mede a
    // fallback e o texto troca/borra depois. `cancelled` cobre o double-mount do
    // StrictMode (o cleanup roda antes da promise resolver). Escrever no term
    // antes do open é seguro: o xterm bufferiza e renderiza ao abrir.
    let cancelled = false
    const fontPx = fontSizeRef.current
    void Promise.race([
      Promise.all([
        document.fonts.load(`${fontPx}px "JetBrains Mono"`),
        document.fonts.load(`bold ${fontPx}px "JetBrains Mono"`),
      ]),
      new Promise((resolve) => setTimeout(resolve, FONT_LOAD_TIMEOUT_MS)),
    ]).then(() => {
      if (cancelled) return
      term.open(host)
      fit.fit()
      resize(term.cols, term.rows)
      term.scrollToBottom()
      observer.observe(host)

      // Renderer WebGL: glifos nítidos e scroll mais fluido que o DOM renderer.
      // Carrega DEPOIS do open (o addon exige o elemento montado). attachWebgl
      // aplica os guards (GPU ligada, modo, visibilidade, cap global) e qualquer
      // falha volta pro DOM renderer sem quebrar o terminal.
      attachWebgl()

      // Safety net: se o timeout venceu a corrida (fonte ainda baixando), refaz
      // atlas e medidas quando todas as fonts do documento assentarem.
      void document.fonts.ready.then(() => {
        if (cancelled) return
        clearSharedAtlas()
        fit.fit()
        resize(term.cols, term.rows)
        term.scrollToBottom()
      })
    })

    // O processo já foi spawnado no clique, então pode já ter emitido bytes.
    // O replay (backlog-replay.ts) decide o que vai pro xterm: o backlog (snapshot
    // do histórico no main) já cobre o live que chegou antes da resposta dele; o
    // que chega depois é escrito na ordem. Idempotente em remounts (StrictMode)
    // porque o term é novo e zerado a cada mount.
    let replay = REPLAY_PENDING
    setDataHandler((data) => {
      gotDataRef.current = true
      // Modo de permissão: relê o rodapé REAL do xterm (debounced) depois que a saída assenta.
      // detectFooterMode enxerga inclusive 'default' (sem indicador). O gate de status evita ler
      // durante 'working'/'starting' (quando o input box/rodapé não está visível).
      if (permTimerRef.current != null) clearTimeout(permTimerRef.current)
      permTimerRef.current = window.setTimeout(() => {
        const t = xtermRef.current
        // Pane oculta não parseia a TUI: o card e o pill só servem a esta pane, e a
        // atenção/notificação vêm do espelho headless do main (tui-menu-watch). O
        // timer segue armado pra cobrir a pane que volta com a saída ainda assentando.
        if (!t || !visibleRef.current) return
        scanTui(t)
      }, 150)
      const step = replayStep(replay, { kind: 'data', data })
      replay = step.state
      if (step.write) term.write(step.write)
    })
    // Replay do backlog: o xterm RESPONDE às queries que estão nos bytes antigos
    // (DA, DSR, DECRQM, OSC 10/11) e essas respostas sairiam pelo onData direto
    // pro prompt vivo — e o backlog é reproduzido a cada abrir/fechar da modal e a
    // cada passo do Alt+./Alt+,. Até o xterm terminar de parsear o backlog (o
    // callback do write), só essas respostas são descartadas: o que o usuário
    // digita (a modal toma o foco na hora) segue pro PTY.
    let replaying = true
    term.onData((d) => {
      const out = replaying ? stripQueryReplies(d) : d
      if (!out) return
      perfKeyWrite()
      write(out)
    })

    void sessionsApi
      .getBacklog(session.id)
      .then(
        (backlog): ReplayEvent => ({ kind: 'backlog', backlog }),
        (): ReplayEvent => ({ kind: 'backlog-failed' }),
      )
      .then((event) => {
        if (xtermRef.current !== term) return
        const step = replayStep(replay, event)
        // Antes de escrever: se o write lançar, o live seguinte não fica preso.
        replay = step.state
        if (event.kind === 'backlog' && step.write) {
          const replayStart = perfStart()
          term.write(step.write, () => {
            replaying = false
            perfEnd('replay', replayStart)
          })
        } else {
          replaying = false
          if (step.write) term.write(step.write)
        }
        // Seed do modo de permissão e do menu TUI a partir do que o backlog desenhou: um
        // prompt já na tela ANTES do mount (ex.: trust prompt numa pane remontada) não
        // gera data event novo — sem este seed o card só apareceria no próximo byte do
        // PTY. Pane montada oculta espera o scan da volta.
        if (visibleRef.current) scanTui(term)
      })

    // Copy-on-select: copiar automaticamente o que for selecionado.
    term.onSelectionChange(() => {
      const sel = term.getSelection()
      if (sel) void navigator.clipboard.writeText(sel)
    })

    const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)

    // Display-only (modelo Warp): o teclado não vai mais pro PTY (disableStdin). Este
    // handler só sobra pros atalhos que fazem sentido num terminal de leitura — e só
    // disparam quando o xterm está focado (ex: depois de clicar pra selecionar texto).
    // Todo o input (texto + teclas de controle) é responsabilidade do Composer.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true

      // Copiar: Ctrl+Shift+C (todas plataformas), ou Cmd+C no mac só se houver seleção.
      if (
        (e.ctrlKey && e.shiftKey && e.key === 'C') ||
        (e.shiftKey && e.key === 'C' && e.metaKey)
      ) {
        const sel = term.getSelection()
        if (sel) void navigator.clipboard.writeText(sel)
        return false
      }
      if (isMac && e.metaKey && !e.shiftKey && e.key === 'c') {
        const sel = term.getSelection()
        if (!sel) return true // sem seleção, deixa o Cmd+C passar
        void navigator.clipboard.writeText(sel)
        return false
      }

      const kbOverrides = useKeybindingsStore.getState().overrides

      // Voltar o foco pro composer (default Ctrl+Shift+E) — o input único da sessão.
      if (matchCombo(e, resolveCombo('terminal.compose', kbOverrides))) {
        composerRef.current?.focus()
        return false
      }

      // Busca no terminal: combo configurável (default Ctrl/Cmd+F). Abre o overlay
      // por-pane ligado ao SearchAddon deste terminal.
      if (matchCombo(e, resolveCombo('terminal.search', kbOverrides))) {
        setSearchOpen(true)
        return false
      }

      // Limpar terminal: combo configurável (default Ctrl+Shift+K).
      if (matchCombo(e, resolveCombo('terminal.clear', kbOverrides))) {
        xtermRef.current?.clear()
        return false
      }

      return true
    })

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      setMenu({
        x: e.clientX,
        y: e.clientY,
        hasSelection: term.hasSelection(),
      })
    }
    host.addEventListener('contextmenu', onContextMenu)

    // Criado aqui, mas só observa o host DEPOIS do open (no gate acima) — fit
    // num terminal ainda não aberto não tem o que medir. Coalescido via rAF:
    // o textarea do Composer crescendo dispara rajadas de resize e o fit sem
    // debounce thrasharia o grid. scrollToBottom re-pina o fundo — no shrink o
    // viewport pode ficar 1 row acima e as status lines da TUI somem sob o
    // overflow-hidden.
    let resizeRaf: number | null = null
    const observer = new ResizeObserver(() => {
      if (resizeRaf != null) cancelAnimationFrame(resizeRaf)
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null
        const t = xtermRef.current
        const f = fitRef.current
        if (!t || !f) return
        f.fit()
        resize(t.cols, t.rows)
        t.scrollToBottom()
      })
    })

    // Tema ao vivo: quando o tema do app muda (Configurações), re-deriva o
    // tema do xterm sem recriar o terminal.
    const offTheme = onThemeChange((tokens) => {
      term.options.theme = xtermTheme(tokens)
      term.options.minimumContrastRatio = xtermMinimumContrast(tokens)
    })

    // Pane visível = host com caixa no viewport E painel à frente no grupo. O observer
    // cobre a troca de área (display:none) e o grid rolado; o painel do dockview cobre a
    // aba inativa do grupo (visibility:hidden, que o observer não enxerga). Nenhum dos
    // dois olha oclusão: pane sob modal, peek, quick look ou overlay segue visível.
    // WebGL só em pane visível: oculta → dispose libera o slot do cap; voltou → re-attach.
    let intersecting = true
    let panelVisible = panelVisibility?.isVisible ?? true
    const syncVisibility = () => {
      const visible = intersecting && panelVisible
      const cameBack = visible && !visibleRef.current
      visibleRef.current = visible
      // Voltou a aparecer: relê de uma vez o que a TUI desenhou com a pane oculta. A
      // leitura síncrona entra no mesmo render que tira o chat da pausa, senão o card
      // de antes de ocultar reapareceria até a segunda leitura; esta espera o write
      // vazio drenar a fila do xterm (write é assíncrono). O modo de permissão é
      // comparado com o visto antes de ocultar (o baseline do aviso não zera), então
      // a troca feita pela CLI nesse meio ainda avisa. Antes do replay do backlog a
      // tela está vazia: quem lê é o seed.
      const rescan = cameBack && replay.replied && !exitedRef.current
      if (rescan) scanTui(term)
      setPaneVisible(visible)
      if (visible) attachWebgl()
      else detachWebgl()
      if (!rescan) return
      term.write('', () => {
        if (xtermRef.current !== term || !visibleRef.current || exitedRef.current) return
        scanTui(term)
      })
    }
    // threshold 0: qualquer pixel visível conta como visível.
    const io = new IntersectionObserver(
      (entries) => {
        intersecting = entries[entries.length - 1]?.isIntersecting ?? true
        syncVisibility()
      },
      { threshold: 0 },
    )
    io.observe(host)
    const panelSub = panelVisibility?.onDidVisibilityChange((event) => {
      panelVisible = event.isVisible
      syncVisibility()
    })
    // Montada já como aba inativa (restore): nasce oculta, sem esperar o observer.
    if (!panelVisible) syncVisibility()

    // O cleanup NÃO mata a sessão — só desfaz o xterm e os listeners. A sessão
    // morre quando a pane é fechada (App.closePane → sessions:kill) ou via botão kill.
    return () => {
      cancelled = true
      host.removeEventListener('contextmenu', onContextMenu)
      if (resizeRaf != null) cancelAnimationFrame(resizeRaf)
      observer.disconnect()
      io.disconnect()
      panelSub?.dispose()
      offTheme()
      linkProvider.dispose()
      setDataHandler(null)
      detachWebgl()
      unregisterAtlas()
      term.dispose()
      xtermRef.current = null
      fitRef.current = null
      searchRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id])

  // Foco no xterm ao (re)entrar no modo terminal, pra digitar direto na TUI sem clicar
  // primeiro. Em chat o host é invisible (não-focável), então não rouba foco lá.
  // Nascido em segundo plano, o foco da montagem não é dele: quem digita está em
  // outra tela (cartão do mapa, Room, card da equipe).
  const focusOnEnter = useRef(!background)
  useEffect(() => {
    if (focusOnEnter.current && mode !== 'chat' && !exited) xtermRef.current?.focus()
    focusOnEnter.current = true
  }, [mode, exited])
  // A marca vale só para esta montagem: sai da pane para a próxima (acordar da
  // hibernação, painel recriado) focar como qualquer aba.
  useEffect(() => {
    if (background && paneId) useAppStore.getState().clearPaneBackground(paneId)
  }, [background, paneId])

  // WebGL só no modo terminal: em chat o xterm fica invisible sob o ChatView —
  // manter um contexto WebGL ali gasta VRAM e ocupa slot do cap global à toa.
  // Voltando pro terminal, re-attach (attachWebgl re-aplica todos os guards).
  useEffect(() => {
    if (mode === 'chat') detachWebgl()
    else attachWebgl()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  // Zoom ao vivo: atualiza a fonte do xterm já montado quando o store muda, sem
  // recriar o terminal (a criação lê o tamanho via getState()).
  useEffect(() => {
    const term = xtermRef.current
    const fit = fitRef.current
    if (!term || !fit) return
    term.options.fontSize = fontSize
    fit.fit()
    resize(term.cols, term.rows)
    term.scrollToBottom()
  }, [fontSize, resize])

  // Scrollback ao vivo: atualiza o histórico do xterm já montado quando o store muda,
  // sem recriar o terminal (a criação lê o valor via getState()).
  useEffect(() => {
    const term = xtermRef.current
    if (!term) return
    term.options.scrollback = scrollback
  }, [scrollback])

  // Mudança de devicePixelRatio (janela movida entre monitores com escalas
  // diferentes, zoom do SO): refaz o atlas de glifos e re-mede — sem isso o
  // texto fica borrado no monitor novo. matchMedia de resolução dispara UMA vez
  // por mudança, então o listener é re-registrado pro dpr novo a cada disparo.
  useEffect(() => {
    let disposed = false
    let mql: MediaQueryList
    let onChange: () => void
    const subscribe = () => {
      mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
      onChange = () => {
        if (disposed) return
        const term = xtermRef.current
        const fit = fitRef.current
        if (term && fit) {
          clearSharedAtlas()
          fit.fit()
          resize(term.cols, term.rows)
          term.scrollToBottom()
        }
        subscribe()
      }
      mql.addEventListener('change', onChange, { once: true })
    }
    subscribe()
    return () => {
      disposed = true
      mql.removeEventListener('change', onChange)
    }
  }, [resize])

  // Cura pós-suspend/focus: no NVIDIA/Wayland o contexto WebGL pode acordar com
  // o glyph atlas corrompido SEM disparar onContextLoss. Em gpu:resumed (main,
  // powerMonitor) e no focus da janela: com WebGL vivo refaz o atlas + repinta;
  // sem WebGL só repinta. Throttle de 5s — focus dispara em rajada e o heal
  // completo (atlas + refresh full) não é de graça.
  useEffect(() => {
    let lastHealAt = 0
    const heal = () => {
      const now = Date.now()
      if (now - lastHealAt < 5000) return
      lastHealAt = now
      const term = xtermRef.current
      if (!term) return
      // clearSharedAtlas já repinta este term (e os vizinhos que dividem o
      // atlas); sem WebGL não há atlas a limpar, só o repaint local.
      if (webglRef.current) clearSharedAtlas()
      else term.refresh(0, term.rows - 1)
    }
    const offResumed = gpuApi.onResumed(heal)
    window.addEventListener('focus', heal)
    return () => {
      offResumed()
      window.removeEventListener('focus', heal)
    }
  }, [])

  // Crash do processo de GPU (broadcast do main): o contexto WebGL morreu por
  // baixo — larga o addon e segue em DOM renderer NA MESMA sessão, sem recriar
  // WebGL neste mount (o driver acabou de provar que não aguenta).
  useEffect(() => {
    const off = gpuApi.onCrashed(() => {
      webglFailedRef.current = true
      detachWebgl()
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Gate de adotabilidade consultado no main (findTranscriptPath). Roda quando o
  // ccSessionId aparece — sessão recém-nascida ainda não tem transcript.
  useEffect(() => {
    let alive = true
    if (!session.ccSessionId) {
      setHasTranscript(false)
      return
    }
    void sessionsApi.isResumable(session.ccSessionId).then((ok) => {
      if (alive) setHasTranscript(ok)
    })
    return () => {
      alive = false
    }
  }, [session.ccSessionId])

  const adoptDisabledReason =
    // No Codex quem confere a conversa é o main, antes de encerrar a sessão.
    linkState !== 'none' || endedLink || session.provider === 'codex'
      ? null
      : !session.ccSessionId || !hasTranscript
        ? 'Sem transcript no disco ainda — relançar como filha perderia o histórico'
        : null

  // Atalhos de sessão no root da pane: por bubbling pegam tanto o textarea do
  // composer quanto o xterm, e ficam naturalmente escopados ao pane focado.
  function onSessionKeyDown(e: React.KeyboardEvent) {
    const kb = useKeybindingsStore.getState().overrides
    const native = e.nativeEvent
    if (matchCombo(native, resolveCombo('session.dictate', kb))) {
      e.preventDefault()
      dictation.toggle()
    } else if (matchCombo(native, resolveCombo('session.summarizeNow', kb))) {
      // Sem preventDefault, o default Ctrl+Shift+R recarrega a janela inteira
      // (hard reload do Chromium) em vez de resumir o turno.
      e.preventDefault()
      summarize.run()
    } else if (matchCombo(native, resolveCombo('session.toggleAutoSummary', kb))) {
      e.preventDefault()
      autoSummary.toggle()
    }
  }

  // ChatView e Composer são memo: o que desce para eles tem identidade fixa (e
  // sempre chama a função do último render), senão cada atividade nova da sessão
  // re-renderizaria o chat inteiro e o campo de texto.
  const toggleMode = useStableCallback(() => onToggleMode?.())
  const respond = useStableCallback(playResponse)
  const reparseMenu = useStableCallback(readTuiMenu)
  const reparsePicker = useStableCallback(readTuiPicker)
  const readInput = useStableCallback(readCliInput)
  const readDraft = useStableCallback(readCliDraft)
  const send = useStableCallback(sendPrompt)
  const insert = useStableCallback(insertPrompt)
  const answer = useStableCallback(answerMenu)
  const pickModel = useStableCallback(selectModel)
  const pickEffort = useStableCallback(selectEffort)
  const pickPermission = useStableCallback(selectPermission)
  // Shift+Tab (CSI Z) cicla o modo de permissão no TUI do claude. A CLI não tem
  // set-exato em runtime (sem /permission) — só este ciclo nativo.
  const cyclePermission = useStableCallback(() => {
    if (!blockPermissionWrite()) write('\x1b[Z')
  })
  // Ctrl+C interrompe o claude (descoberta da ação que antes era só teclado).
  const interrupt = useStableCallback(() => write('\x03'))

  // A barra só lê status e modelo (o tipo da prop garante): recortar aqui evita
  // refazê-la, e o Composer com ela, a cada token ou texto novo do transcript.
  const toolbarStatus = activityStatus
  const toolbarModel = activityModel
  const toolbarActivity = useMemo<ToolbarActivity | null>(
    () => (toolbarStatus ? { status: toolbarStatus, model: toolbarModel } : null),
    [toolbarStatus, toolbarModel],
  )
  const toolbarCompact = composer === 'compact'
  const claudeOnlyReason = caps.tuiMenus ? null : CLAUDE_ONLY_REASON
  // dictation/summarize/autoSummary entram inteiros nas deps: os hooks devolvem
  // o mesmo objeto enquanto o estado deles não muda, e um novo quando muda.
  const toolbar = useMemo(
    () => (
      <ComposerToolbar
        compact={toolbarCompact}
        claudeOnlyReason={claudeOnlyReason}
        activity={toolbarActivity}
        canSwitch={canSwitchModel}
        pending={pending}
        activeEffort={activeEffort}
        xhighCapable={xhighCapable}
        ultracodeActive={ultracodeActive}
        currentMode={currentMode}
        onSelectModel={pickModel}
        onSelectEffort={pickEffort}
        onCyclePermission={cyclePermission}
        // Seleção direta: "pula" até o modo escolhido ciclando Shift+Tab e
        // observando o modo parseado (selectPermission + effect acima).
        onSelectPermission={pickPermission}
        onInterrupt={interrupt}
        // Ditado por voz: o texto transcrito entra no DRAFT do composer —
        // visível/editável nos dois modos (escrever no PTY sumiria o texto
        // em modo chat, onde o xterm fica invisible). Envio pelo submit normal.
        voice={dictation}
        // Controles de resumo por sessão: sem ccSessionId não há a quem
        // pedir resumo, e a ausência da prop é o que tira o controle da barra.
        summarize={ccSessionId ? summarize : undefined}
        autoSummary={ccSessionId ? autoSummary : undefined}
      />
    ),
    [
      toolbarCompact,
      claudeOnlyReason,
      toolbarActivity,
      canSwitchModel,
      pending,
      activeEffort,
      xhighCapable,
      ultracodeActive,
      currentMode,
      pickModel,
      pickEffort,
      cyclePermission,
      pickPermission,
      interrupt,
      dictation,
      ccSessionId,
      summarize,
      autoSummary,
    ],
  )

  return (
    // data-*: o dockview monta o conteúdo fora da árvore do grupo, sem id no DOM;
    // é por aqui que um cenário e2e acha o pane de UMA sessão e o modo dele.
    <div
      data-testid="session-pane"
      data-session-id={session.id}
      data-pane-mode={mode}
      className="flex h-full flex-col"
      onKeyDown={onSessionKeyDown}
    >
      {chrome === 'full' && (
        <LiveSessionHeader
          cell={activityCell}
          projectName={projectName}
          projectIcon={projectIcon}
          projectColor={projectColor}
          repoLabel={repoLabel}
          repoPath={repoPath}
          displayTitle={displayTitle}
          nameValue={ownTitle ?? activityName ?? title ?? ''}
          isNamed={isNamed}
          titleHint={isAutoTitle ? 'Título automático — clique para renomear' : null}
          canRename={canRename}
          onCommitRename={commitRename}
          exited={exited}
          claudeNotFound={claudeNotFound}
          exitCode={exitCode}
          error={error}
          mode={mode}
          onToggleMode={caps.chatView ? onToggleMode : undefined}
          toggleDisabledReason={caps.chatView ? null : CLAUDE_ONLY_REASON}
          onMinimize={onClose}
          onEndSession={() => endSessionAsked(session.id)}
          linkedChild={linkedChild}
          // Sem ccSessionId não há transcript pra destilar (sessão sem 1ª
          // resposta ainda) — a ação some em vez de abrir um diálogo que já
          // nasceria em erro.
          onPassBaton={
            session.ccSessionId || session.provider === 'codex'
              ? () => setBatonOpen(true)
              : undefined
          }
          onAdopt={() =>
            linkState === 'none' && !endedLink ? setAdoptOpen(true) : setLinkOpen(true)
          }
          adoptDisabledReason={adoptDisabledReason}
          adoptLabel={
            linkState === 'relinkable'
              ? 'Re-vincular à mãe — reativa o vínculo existente, sem reiniciar a sessão'
              : linkState === 'active'
                ? 'Vínculo com a mãe — trocar mãe ou desvincular'
                : endedLink
                  ? 'Vínculo encerrado — desvincular ou tornar filha de novo'
                  : undefined
          }
          feature={sessionFeature}
          sessionId={session.id}
          repoId={session.repoId}
        />
      )}

      {/* Adotada: a sessão passa a viver no painel da equipe, então a pane sai
          da vista (detach, não kill — o processo relançado segue vivo). O
          caminho de volta é o promoteToTab do quick look. */}
      <AdoptSessionDialog
        open={adoptOpen}
        onClose={() => setAdoptOpen(false)}
        sessionId={session.id}
        displayTitle={displayTitle}
        codex={session.provider === 'codex'}
        onAdopted={() => onClose()}
      />

      {childLink && (childLink.state !== 'none' || endedLink) && (
        <ChildLinkDialog
          open={linkOpen}
          onClose={() => setLinkOpen(false)}
          sessionId={session.id}
          displayTitle={displayTitle}
          link={childLink}
          onAdoptNew={() => setAdoptOpen(true)}
        />
      )}

      <BatonDialog
        open={batonOpen}
        fromCodex={session.provider === 'codex'}
        onClose={() => setBatonOpen(false)}
        sessionId={session.id}
        ccSessionId={session.ccSessionId}
        repoLabel={repoLabel}
      />

      {/* Banner só pro caso "claude não encontrado" (precisa do CTA de config);
          exit normal fecha a pane sozinho com toast (effect acima). */}
      {exited && claudeNotFound && (
        <div
          className="flex items-center justify-between gap-g3 border-b border-border bg-surface px-g4 py-g2 text-caption"
          style={{ color: 'var(--color-text-dim)' }}
        >
          <span className="text-text">
            <span className="text-danger">claude não encontrado</span> — verifique a instalação ou
            configure o comando em Configurações.
          </span>
          <div className="flex shrink-0 items-center gap-g2">
            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded-control border border-border px-g2 py-g0h hover:bg-surface-2 hover:text-text"
              >
                Configurações
              </button>
            )}
            {onReopen && (
              <button
                type="button"
                onClick={onReopen}
                className="rounded-control border border-border px-g2 py-g0h text-text hover:bg-surface-2 hover:text-accent"
              >
                Reabrir
              </button>
            )}
          </div>
        </div>
      )}

      {/* min-h-[200px] (~11 rows na fonte default): garante espaço pra TUI
          desenhar a caixa de input + status lines mesmo com o composer expandido. */}
      <div className="relative min-h-[200px] flex-1 overflow-hidden">
        {/* xterm SEMPRE montado: em modo chat só ocultamos visualmente (invisible,
            não hidden, pra a caixa de layout sobreviver e o fit() seguir medindo
            certo). O PTY e o scrollback seguem vivos por baixo. */}
        <div
          ref={hostRef}
          data-font-size={fontSize}
          className={`h-full bg-bg p-g2 ${mode === 'chat' ? 'invisible' : ''}`}
        />

        {mode === 'chat' && session.provider === 'codex' && (
          <CodexChatView
            sessionId={session.id}
            status={activityStatus}
            paused={!paneVisible}
            onToggleMode={onToggleMode && toggleMode}
          />
        )}
        {mode === 'chat' && session.provider !== 'codex' && (
          <ChatView
            ref={chatViewRef}
            sessionId={session.id}
            ccSessionId={ccSessionId}
            status={activityStatus}
            onToggleMode={onToggleMode && toggleMode}
            // Cliques nos cards interativos → teclas no PTY vivo, mesmo write()
            // do onForwardKey do composer (ver respond-keys).
            onRespond={respond}
            onPlanApproved={setCurrentMode}
            // Momento pendente clicável: menu TUI parseado do buffer do xterm
            // (o transcript não expõe perguntas pendentes). reparseMenu é o
            // guard de clique — re-parse fresco antes de digitar.
            tuiMenu={pendingTuiMenu}
            reparseMenu={reparseMenu}
            tuiPicker={pendingTuiPicker}
            reparsePicker={reparsePicker}
            cliDraft={cliDraft}
            readCliInput={readInput}
            isChild={linkState === 'active'}
            paused={!paneVisible}
          />
        )}

        {searchOpen && (
          <div
            className="absolute right-g3 top-g3 z-40 flex items-center gap-g1 rounded-control border border-border bg-bg px-g2 py-g1 text-caption shadow-elevation-2"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              autoFocus
              value={searchQuery}
              placeholder="Buscar…"
              onChange={(e) => {
                const value = e.target.value
                setSearchQuery(value)
                searchRef.current?.findNext(value)
              }}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (e.shiftKey) searchRef.current?.findPrevious(searchQuery)
                  else searchRef.current?.findNext(searchQuery)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setSearchOpen(false)
                  xtermRef.current?.focus()
                }
              }}
              className="w-g40 bg-transparent text-text outline-none placeholder:text-text-dim"
            />
            <button
              type="button"
              title="Anterior (Shift+Enter)"
              onClick={() => searchRef.current?.findPrevious(searchQuery)}
              className="rounded-control px-g1 text-text-dim hover:text-accent"
            >
              ↑
            </button>
            <button
              type="button"
              title="Próximo (Enter)"
              onClick={() => searchRef.current?.findNext(searchQuery)}
              className="rounded-control px-g1 text-text-dim hover:text-accent"
            >
              ↓
            </button>
            <button
              type="button"
              title="Fechar (Esc)"
              onClick={() => {
                setSearchOpen(false)
                xtermRef.current?.focus()
              }}
              className="rounded-control px-g1 text-text-dim hover:text-danger"
            >
              ✕
            </button>
          </div>
        )}
      </div>

      {/* HUD fino de agentes (statusline): FORA do container relative, entre o
          terminal e o composer — visível nos dois modos (terminal e chat). */}
      {/* Com hudStatus quem monta (a modal do mapa) já mostra o status no header:
          o HUD só aparece se houver subagentes — sem eles, era o mesmo
          "trabalhando há Xs" repetido numa faixa a mais. */}
      {!exited && composer === 'full' && (!hudStatus || hasSubagents) && (
        <LiveAgentHud cell={activityCell} status={hudStatus} />
      )}

      {/* Resumo falado do último turno (modo voz) — faixa acima do composer,
          fora do fluxo de mensagens do chat (transcript é read-only). */}
      {!exited && composer === 'full' && <SummaryChip ccSessionId={ccSessionId} />}

      {!exited && (
        <Composer
          sessionId={session.id}
          paneId={paneId ?? null}
          ccSessionId={ccSessionId}
          ref={composerRef}
          onSend={send}
          inputLabel={session.provider === 'codex' ? 'Escreva um prompt para o Codex' : undefined}
          sendBlockedReason={legacyChat ? 'Abra o terminal para enviar' : undefined}
          onInsert={legacyChat ? undefined : insert}
          // Modelo Warp: o composer encaminha teclas de controle/navegação direto pro
          // PTY (write escreve no pty, fora do xterm display-only).
          onForwardKey={legacyChat ? undefined : write}
          readMenu={reparseMenu}
          readPicker={reparsePicker}
          readCliDraft={readDraft}
          openMenuFp={pendingTuiMenu ? menuFingerprint(pendingTuiMenu) : null}
          onMenuAnswer={answer}
          // Recolher o dock só faz sentido no modo terminal (em chat o dock é completo).
          collapsible={mode === 'terminal' && composer === 'full'}
          compact={composer === 'compact'}
          toolbar={legacyChat ? null : toolbar}
        />
      )}

      {menu && (
        <div
          className="fixed z-50 min-w-g24 overflow-hidden rounded-control border border-border bg-surface-2 py-g1 text-caption shadow-elevation-2"
          style={{ top: menu.y, left: menu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.hasSelection && (
            <button
              type="button"
              onClick={() => {
                copySelection()
                setMenu(null)
              }}
              className="block w-full px-g3 py-g1 text-left hover:bg-surface hover:text-accent"
            >
              Copiar
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              xtermRef.current?.clear()
              setMenu(null)
            }}
            className="block w-full px-g3 py-g1 text-left hover:bg-surface hover:text-accent"
          >
            Limpar
          </button>
        </div>
      )}
    </div>
  )
}

type ActivityCell = ValueCell<SessionActivity | null>

// Header e HUD mostram os campos voláteis do activity (lastText, lastActivityAt, tokens,
// subagents): assinam a célula aqui, e só eles re-renderizam a cada evento.
function LiveSessionHeader({
  cell,
  ...props
}: Omit<ComponentProps<typeof SessionHeader>, 'activity'> & { cell: ActivityCell }) {
  const activity = useCellValue(cell)
  return <SessionHeader {...props} activity={activity} />
}

function LiveAgentHud({
  cell,
  status,
}: Omit<ComponentProps<typeof AgentHud>, 'activity'> & { cell: ActivityCell }) {
  const activity = useCellValue(cell)
  return <AgentHud activity={activity} status={status} />
}
