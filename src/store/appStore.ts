import { create } from 'zustand'
import { handoffsApi, motherPinsApi, prefsApi, roomApi, sessionsApi, workspaceApi } from '@/lib/ipc'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { dismissToast, showToast } from '@/features/notifications/toast-store'
import { composerDraftKey } from '@/features/sessions/composer-draft-persister'
import { paneActivity } from '@/features/sessions/pane-activity'
import { oomToastText } from '@/features/sessions/oom-toast'
import { useTerminalLease } from '@/features/sessions/terminal-lease'
import { useSessionFeatureStore } from '@/store/sessionFeatureStore'
import { providerSupports } from '../../shared/agent-providers'
import { layoutToRestore } from '../../shared/dock-layout-restore'
import { LAZY_RESTORE_PREF } from '../../shared/lazy-restore'
import { mergeGlobalActivity, reconcileLiveSessions } from '../../shared/live-activity-merge'
import type { PaneCheckRequest, SessionHibernatedEvent } from '../../shared/hibernate'
import type {
  AdvisorModel,
  AgentProviderId,
  EffortLevel,
  LiveSessionInfo,
  DormantBecameLiveEvent,
  DormantPaneInfo,
  PaneSnapshot,
  PermissionMode,
  PtyExitEvent,
  Repo,
  ScopeOomEvent,
  Session,
  WakeRequest,
} from '../../shared/types/ipc'
import type { StartMotherInput, StartMotherResult } from '../../shared/types/feature-room'
import type { LiveSessionCore } from './live-session-selectors'
import { liveSessionLabel } from '@/features/session-switcher/session-label'

export type Area =
  | 'projects'
  | 'cc-configs'
  | 'metrics'
  | 'features'
  | 'overview'
  | 'objectives'
  | 'tasks'
  | 'architecture'
  | 'handoffs'
  | 'diagrams'
  | 'design'
  | 'room'

// Persistência leve do estado colapsado da sidebar (mesmo padrão do
// keybindings-store: localStorage no renderer, sem IPC/DB).
const SIDEBAR_COLLAPSED_KEY = 'cm:sidebar-collapsed'

function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    // localStorage indisponível — estado segue só em memória.
  }
}

// Display da pane: terminal cru (xterm/PTY) ou chat renderizado do transcript. O
// PTY segue vivo nos dois modos; chat é só uma camada de leitura por cima.
export type PaneMode = 'terminal' | 'chat'

// A escolha acompanha este pedido, inclusive quando dois diálogos são
// confirmados em sequência. O mapa abre sem pane e não altera o próximo pedido.
export interface OpenSessionOptions {
  codexNative?: boolean
  codexEffort?: string
  codexAutoReview?: boolean
  provider: AgentProviderId
  featureId?: string
  name?: string
  initialCommand?: string
  model?: string
  effort?: EffortLevel
  systemPromptText?: string
  permissionMode?: PermissionMode
  advisorModel?: AdvisorModel
  paneMode?: PaneMode
}

export interface ActivePane {
  // A sessão reanexada pelo mapa pode não informar a permissão original.
  codexPermission?: 'default' | 'plan'
  paneId: string
  session: Session
  // null = sessão avulsa (sem repo/projeto), rodando no scratch dir.
  repo: Repo | null
  projectName: string | null
  projectIcon: string | null
  projectColor: string | null
  mode: PaneMode
  // Lazy restore: aba restaurada sem processo. A session é sintética
  // (id 'dormant:<cc>', status 'exited') e NUNCA vai a IPC; acorda por
  // ativação explícita (wakeDormantPane), mantendo o paneId.
  dormant?: true
  // Dormant porque o resume do boot falhou (ex.: conversa aberta em outro
  // processo). A aba fica no layout e no open_panes com o erro à vista e o
  // Retomar; vale mesmo com a pref de lazy restore desligada.
  restoreError?: string
  // Dormant porque a sessão hibernou por ociosidade (o main deu /exit nela): a
  // aba mostra "hibernada" no lugar de "dormindo". O wake é o mesmo.
  dormantReason?: 'hibernated'
  // Nasceu em segundo plano (focusOrOpenSession com background): o mapa não cede
  // a vista e o terminal novo não toma o teclado de quem digita em outra tela. O
  // layout a cria como aba inativa; sem outra aba ao lado ela entra ativa (inativa,
  // ficaria vazia) e é o Terminal que deixa de focar ao montar. Vale para essa
  // montagem só: o Terminal a apaga (clearPaneBackground), senão a aba acordaria
  // da hibernação sem teclado. Não vai ao open_panes.
  background?: true
}

const DORMANT_ID_PREFIX = 'dormant:'

// Identidade da pane: chave do layout do dockview e do rascunho durável do
// Composer ('pane:<id>'). Única sempre — nunca derivada do cc (duas panes da
// mesma conversa dividiriam o rascunho) nem só do relógio (dois spawns no
// mesmo ms colidiriam).
export function newPaneId(): string {
  const uuid =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `pane-${uuid}`
}

// Snapshot antigo (ou de um caminho que não gravou paneId) ganha um id agora; o
// persist do fim do restore o grava no open_panes e o próximo boot o reusa.
function withStablePaneIds(snapshots: PaneSnapshot[]): {
  snapshots: PaneSnapshot[]
  generated: boolean
} {
  let generated = false
  const out = snapshots.map((snap) => {
    if (snap.paneId) return snap
    generated = true
    return { ...snap, paneId: newPaneId() }
  })
  return { snapshots: out, generated }
}

export function isDormantSessionId(id: string | null | undefined): boolean {
  return !!id && id.startsWith(DORMANT_ID_PREFIX)
}

function snapshotId(snap: PaneSnapshot): string {
  return snap.provider === 'codex' ? snap.codexSessionId : snap.ccSessionId
}

function paneRestoreId(pane: ActivePane): string | null {
  if (pane.session.provider !== 'codex') return pane.session.ccSessionId
  return pane.dormant ? pane.session.id.slice(DORMANT_ID_PREFIX.length) : pane.session.id
}

function dormantPaneFromSnapshot(
  snap: PaneSnapshot,
  paneId: string,
  restoreError?: string,
): ActivePane {
  return {
    paneId,
    session: {
      id: `${DORMANT_ID_PREFIX}${snapshotId(snap)}`,
      repoId: snap.repo?.id ?? null,
      ccSessionId: snap.ccSessionId,
      title: null,
      titleSource: null,
      paneId,
      status: 'exited',
      startedAt: Date.now(),
      endedAt: null,
      provider: snap.provider ?? 'claude',
    },
    repo: snap.repo,
    projectName: snap.projectName,
    projectIcon: snap.projectIcon,
    projectColor: snap.projectColor ?? null,
    mode: snap.provider === 'codex' ? 'terminal' : readPaneMode(snap.ccSessionId),
    dormant: true,
    ...(restoreError ? { restoreError } : {}),
  }
}

// Pane ativa do layout salvo do dockview: activeGroup → o grupo na árvore do
// grid → activeView. Ela sobe eager (é a que o usuário vê ao abrir). Formato
// inesperado = nenhuma, sem quebrar o boot.
export function activePaneIdFromLayout(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const layout = JSON.parse(raw) as {
      activeGroup?: unknown
      grid?: { root?: unknown }
      floatingGroups?: { data?: unknown }[]
    }
    if (typeof layout?.activeGroup !== 'string') return null
    const stack: unknown[] = [layout.grid?.root, ...(layout.floatingGroups ?? [])]
    while (stack.length) {
      const node = stack.pop() as { data?: unknown } | null | undefined
      if (!node || typeof node !== 'object') continue
      if (Array.isArray(node.data)) {
        stack.push(...node.data)
        continue
      }
      const group = node.data as { id?: unknown; views?: unknown; activeView?: unknown }
      if (group?.id !== layout.activeGroup) continue
      if (typeof group.activeView === 'string') return group.activeView
      return Array.isArray(group.views) && typeof group.views[0] === 'string'
        ? group.views[0]
        : null
    }
    return null
  } catch {
    return null
  }
}

// Memória leve do último modo por sessão (chave = ccSessionId), no mesmo padrão
// localStorage do estado da sidebar. Sobrevive a resume/restore/remount sem ir ao
// DB — o modo é preferência de visualização, não estado de sessão.
const PANE_MODE_KEY = 'cm:pane-modes'

// Espelho síncrono do default global (`session.defaultPaneMode`, em app_prefs).
// readPaneMode roda em caminhos síncronos (criação de pane), mas a pref vem de
// SQLite via IPC — o AppShell carrega no boot e empurra o valor pra cá.
let defaultPaneMode: PaneMode = 'terminal'

export function setDefaultPaneModeFallback(mode: PaneMode): void {
  defaultPaneMode = mode
}

function readPaneModes(): Record<string, PaneMode> {
  try {
    const raw = localStorage.getItem(PANE_MODE_KEY)
    return raw ? (JSON.parse(raw) as Record<string, PaneMode>) : {}
  } catch {
    return {}
  }
}

function readPaneMode(ccSessionId: string | null): PaneMode {
  if (!ccSessionId) return defaultPaneMode
  return readPaneModes()[ccSessionId] ?? defaultPaneMode
}

function writePaneMode(ccSessionId: string | null, mode: PaneMode): void {
  if (!ccSessionId) return
  try {
    const all = readPaneModes()
    all[ccSessionId] = mode
    localStorage.setItem(PANE_MODE_KEY, JSON.stringify(all))
  } catch {
    // localStorage indisponível — o modo segue só na pane em memória.
  }
}

let savePanesTimer: ReturnType<typeof setTimeout> | null = null

// Encerramentos pendentes (janela de undo): a UI some na hora, mas o kill do
// processo só dispara quando o timer expira. "Desfazer" cancela o timer e
// restaura pane/chip — nada foi morto ainda. Snapshot guardado pra restaurar.
const END_UNDO_MS = 5000
// Graça entre o toast sumir e o kill disparar. O timer do kill começa síncrono
// no endSession, mas o auto-dismiss do toast só começa um render depois — sem
// folga, o toast sobrevive ao kill por uma janela curta e "Desfazer" viraria
// no-op com o PTY já morto. A graça garante: toast visível ⇒ undo ainda vale.
const END_KILL_GRACE_MS = 750
const pendingEnds = new Map<
  string,
  {
    timer: ReturnType<typeof setTimeout>
    pane: ActivePane | null
    live: LiveSessionInfo | null
    toastId: number
  }
>()

// "Encerrada pelo usuário" mora no handoff da filha (o main resolve se a sessão é
// filha vinculada; se não for, é no-op). Gravada no clique, e não no kill, para o
// quit dentro da janela de undo não ressuscitar a filha no boot. Falha não segura
// o encerramento pedido: sem a marca, a mãe é avisada como se a filha tivesse
// caído e o boot a retoma — o comportamento de antes desta marca.
function markEndedByUser(sessionId: string, ended: boolean): void {
  handoffsApi.setChildEnded({ sessionId, ended }).catch((err: unknown) => {
    console.error('[sessions] falha ao gravar "encerrada pelo usuário":', err)
  })
}

// A guarda do main re-anexa a PTY viva da conversa, inclusive uma que está na
// janela de undo de um endSession: quem acabou de retomá-la a quer viva, então o
// kill agendado (e o toast de desfazer, que não teria mais o que desfazer) caem,
// e com eles a marca de encerrada.
function cancelPendingEnd(sessionId: string): void {
  const pending = pendingEnds.get(sessionId)
  if (!pending) return
  clearTimeout(pending.timer)
  pendingEnds.delete(sessionId)
  dismissToast(pending.toastId)
  markEndedByUser(sessionId, false)
}

// Ids na janela de undo do Encerrar. O Pista exclui esses do prune de
// pins: a sessão já sumiu do snapshot (refresh filtra pendingEnds), mas pode
// voltar via "Desfazer" — e deve voltar ainda fixada.
export function pendingEndSessionIds(): ReadonlySet<string> {
  return new Set(pendingEnds.keys())
}

// Fechamento de pane: o rascunho dela é apagado só quando a janela do Desfazer
// expira (com a mesma graça do kill do endSession) e a pane não voltou. Devolve
// o cancelamento, chamado pelo Desfazer.
function scheduleDraftExpiry(paneId: string): () => void {
  const timer = setTimeout(() => {
    if (useAppStore.getState().panes.some((p) => p.paneId === paneId)) return
    const key = composerDraftKey(paneId, null) as string
    sessionsApi.clearDraft(key).catch((err: unknown) => {
      console.error('[composer] falha ao apagar o rascunho da aba fechada:', err)
    })
  }, END_UNDO_MS + END_KILL_GRACE_MS)
  return () => clearTimeout(timer)
}

function openPaneIds(): string[] {
  return useAppStore.getState().panes.map((p) => p.paneId)
}

// Pane nova de uma conversa que já teve pane (reabrir pela lista): antes de ela
// entrar no store (e o Composer hidratar 'pane:<id>'), herda o rascunho das panes
// fechadas da mesma conversa. Falha não segura a abertura.
async function adoptDraftInto(paneId: string, ccSessionId: string): Promise<void> {
  try {
    await sessionsApi.adoptDraft({ paneId, ccSessionId, openPaneIds: openPaneIds() })
  } catch (err) {
    console.error('[composer] falha ao herdar o rascunho da conversa:', err)
  }
}

// GC dos rascunhos, só depois de um restore bem-sucedido: com o restore bloqueado
// as panes ainda não voltaram e o GC não sabe quais vivem.
async function collectDraftGarbage(): Promise<void> {
  const panes = useAppStore
    .getState()
    .panes.map((p) => ({ paneId: p.paneId, ccSessionId: p.session.ccSessionId ?? null }))
  try {
    await sessionsApi.gcDrafts(panes)
  } catch (err) {
    console.error('[composer] GC dos rascunhos falhou:', err)
  }
}

// Encerrar confirmado: os rascunhos da conversa só saem depois do kill.
async function killAndClearDrafts(
  sessionId: string,
  pane: ActivePane | null,
  live: LiveSessionInfo | null,
): Promise<void> {
  try {
    await sessionsApi.kill(sessionId)
    await sessionsApi.clearSessionDrafts({
      ccSessionId: pane?.session.ccSessionId ?? live?.ccSessionId ?? null,
      paneId: pane?.paneId ?? null,
      openPaneIds: openPaneIds(),
    })
  } catch (err) {
    console.error('[sessions] encerrar: kill ou limpeza dos rascunhos falhou:', err)
  }
}

// Guarda o auto-restore contra a dupla montagem do StrictMode (rodaria 2x).
let restoreStarted = false
// Reserva síncrona de ccSessionIds em resume — fecha a corrida entre o check de
// duplicata e o `await` do spawn (duas chamadas concorrentes passariam o check).
// O valor é o desfecho do resume em voo: null = subiu; string = o erro.
const resuming = new Map<string, Promise<string | null>>()

// Dono único da assinatura do stream global de atividade (strip + overlay leem o
// mesmo `liveSessions`). `offGlobalActivity` guarda o unsubscribe do onGlobalActivity;
// `liveWatchStarted` guarda contra o duplo-mount do StrictMode.
let offGlobalActivity: (() => void) | null = null
let offPtyExit: (() => void) | null = null
let offRoomChanged: (() => void) | null = null
let roomRefreshTimer: ReturnType<typeof setTimeout> | null = null
let liveWatchStarted = false
// Ciclo do watch: muda a cada start e a cada stop. Stop seguido de start durante
// um await devolve `liveWatchStarted` a true, e só o ciclo denuncia a troca.
let liveWatchCycle = 0
let offWakeRequest: (() => void) | null = null
let offDormantBecameLive: (() => void) | null = null
let offHibernated: (() => void) | null = null
let offAutoTitled: (() => void) | null = null
let offRenamed: (() => void) | null = null
let offPaneCheck: (() => void) | null = null
// sessions.id das PTYs que saíram por hibernação: o pty:exit que chega logo
// depois não fecha a pane nem mostra o toast de sessão encerrada (Terminal).
const hibernatedSessionIds = new Set<string>()
export function isHibernatedSession(sessionId: string): boolean {
  return hibernatedSessionIds.has(sessionId)
}
// sessions.id das PTYs que já saíram. O Terminal fecha a própria aba no pty:exit
// (closePane): ali o aviso não pode dizer que a sessão segue rodando.
const exitedSessions = new Map<string, PtyExitEvent>()
export function hasSessionExited(sessionId: string): boolean {
  return exitedSessions.has(sessionId)
}

export function isInterruptedCodexResume(sessionId: string): boolean {
  return exitedSessions.get(sessionId)?.codexResumeInterrupted === true
}

// The exit can arrive before the resume IPC reply or before the terminal mounts.
// Keep the pane ID (layout and draft) and retry from the latest Pitwall session.
function recoverInterruptedResume(pane: ActivePane): ActivePane {
  const { session } = pane
  if (!isInterruptedCodexResume(session.id)) return pane
  const live = useAppStore.getState().liveSessions.find((s) => s.id === session.id)
  return {
    ...pane,
    session: {
      ...session,
      id: DORMANT_ID_PREFIX + session.id,
      status: 'exited',
      title: live ? liveSessionLabel(live) : session.title,
    },
    dormant: true,
    restoreError: 'o Codex saiu antes de se conectar ao Pitwall. Tente novamente.',
  }
}

let offOom: (() => void) | null = null
// Um wake em voo por paneId: ativação + clique + pedido do main ao mesmo tempo
// resultam num único resume.
const wakes = new Map<string, Promise<string | null>>()
// cc dos wakes em voo: a pane pode sair do store (closePane) antes de o resume
// voltar, e o restore não pode pôr uma dormant para uma conversa subindo.
const wakingCc = new Set<string>()
// paneIds encerradas (endSession) com o wake em voo: o resume que voltar é morto.
// closePane é detach e não entra aqui: a PTY fica em background, como sempre.
const endedWhileWaking = new Set<string>()
// room:changed chega em rajada (handoffs/loop coalescidos a 300ms no main);
// um refetch por janela basta.
export const ROOM_REFRESH_DEBOUNCE_MS = 150

// Durante o restore as panes entram aos poucos (attached, eager, dormant): um save
// no meio gravaria um subconjunto no open_panes, e é ele que o próximo boot
// restaura se o app cair agora. O save fica para o fim, com o conjunto final.
let restoringDepth = 0
let persistDeferred = false
// Restore em curso: o snapshot salvo que ainda não entrou no store. Uma ação do
// usuário no meio (abrir, fechar) grava na hora o conjunto COMPLETO — store + o
// que falta restaurar —, nunca um subconjunto. As panes que o próprio restore
// põe seguem no defer: elas não mudam o conjunto, só o completam.
let restorePending: PaneSnapshot[] | null = null
// paneIds do último conjunto que o open_panes tem durante o restore.
let restoreSavedKey = ''
// Fechadas pelo usuário durante o restore: o restore não as põe de volta.
const restoreClosedPanes = new Set<string>()
const restoreClosedCc = new Set<string>()
// Restore bloqueado (crash-loop): o open_panes guarda as abas que o banner ainda
// pode restaurar. Uma aba aberta enquanto isso não pode sobrescrevê-las.
let blockedSnapshots: PaneSnapshot[] | null = null

// Segura o persist até o restore saber o que vai restaurar. Como o save estrutural
// é imediato, uma aba aberta enquanto o boot ainda lê o estado/a pref gravaria só
// ela no open_panes — e um kill ali perderia as outras. Libera uma vez só.
function holdPersist(): () => void {
  restoringDepth += 1
  let released = false
  return () => {
    if (released) return
    released = true
    restoringDepth -= 1
    releaseRestoreHold()
  }
}

function releaseRestoreHold(): void {
  if (restoringDepth > 0) return
  restorePending = null
  restoreSavedKey = ''
  restoreClosedPanes.clear()
  restoreClosedCc.clear()
  if (persistDeferred) {
    persistDeferred = false
    schedulePersist(useAppStore.getState().panes)
  }
}

async function withPersistDeferred<T>(
  snapshots: PaneSnapshot[],
  run: () => Promise<T>,
): Promise<T> {
  if (restoringDepth === 0 && savePanesTimer) {
    // Um save agendado antes do restore cairia no meio dele com o conjunto velho.
    clearTimeout(savePanesTimer)
    savePanesTimer = null
    persistDeferred = true
  }
  restoringDepth += 1
  if (restorePending === null) {
    restorePending = snapshots
    restoreSavedKey = snapshotsKey(snapshots)
  } else {
    const known = new Set(restorePending.map(snapshotId))
    restorePending = [...restorePending, ...snapshots.filter((s) => !known.has(snapshotId(s)))]
  }
  // Uma aba aberta enquanto o boot lia o estado ficou segurada: grava já, completa.
  if (persistDeferred) persistDuringRestore(useAppStore.getState().panes)
  try {
    return await run()
  } finally {
    restoringDepth -= 1
    releaseRestoreHold()
  }
}

function snapshotsKey(snaps: PaneSnapshot[]): string {
  // A second quit mid-restore must see the new ID returned by resumeCodex.
  return snaps
    .map((s) =>
      s.provider === 'codex' ? `${s.paneId}|${s.codexSessionId}` : s.paneId ?? s.ccSessionId,
    )
    .sort()
    .join('\n')
}

// Keep pending tabs when a user action or a Codex resume changes the saved set.
function persistDuringRestore(panes: ActivePane[]): void {
  persistDeferred = true
  if (!restorePending) return
  // Fechada pelo usuário que o resume do restore ainda pôs no store: sai em seguida.
  const current = toPaneSnapshots(panes).filter(
    (s) => !(s.paneId && restoreClosedPanes.has(s.paneId)),
  )
  const present = new Set(current.flatMap((s) => [snapshotId(s), s.paneId ?? '']))
  restorePending = restorePending.filter(
    (s) => !present.has(snapshotId(s)) && !(s.paneId && present.has(s.paneId)),
  )
  const snaps = [...current, ...restorePending]
  const key = snapshotsKey(snaps)
  if (key === restoreSavedKey) return
  restoreSavedKey = key
  void workspaceApi.savePanes(snaps)
}

// Fechar durante o restore tira a aba do conjunto, inclusive uma salva que o
// restore ainda não pôs.
function closeDuringRestore(paneId: string, ccSessionId: string | null): void {
  if (!restorePending) return
  const snap = restorePending.find((s) => s.paneId === paneId)
  restoreClosedPanes.add(paneId)
  const cc = ccSessionId ?? snap?.ccSessionId
  if (cc) restoreClosedCc.add(cc)
  restorePending = restorePending.filter((s) => s.paneId !== paneId)
}

function closedDuringRestore(snap: PaneSnapshot): boolean {
  return (
    restoreClosedCc.has(snapshotId(snap)) ||
    (snap.paneId ? restoreClosedPanes.has(snap.paneId) : false)
  )
}

function toPaneSnapshots(panes: ActivePane[]): PaneSnapshot[] {
  const snapshots: PaneSnapshot[] = []
  for (const pane of panes) {
    const id = paneRestoreId(pane)
    if (!id) continue
    const { repo, projectName, projectIcon, projectColor, paneId } = pane
    const common = { repo, projectName, projectIcon, projectColor, paneId }
    snapshots.push(
      pane.session.provider === 'codex'
        ? { ...common, provider: 'codex', codexSessionId: id, ccSessionId: null }
        : { ...common, ccSessionId: id },
    )
  }
  return snapshots
}

function structuralKey(panes: ActivePane[]): string {
  return panes
    .flatMap((p) => {
      const id = paneRestoreId(p)
      return id ? [`${id}|${p.paneId}|${p.dormant ? 'd' : 'l'}`] : []
    })
    .join('\n')
}

let pendingPanes: ActivePane[] | null = null
let lastSavedKey: string | null = null
let flushQueued = false

function flushPersist(): void {
  flushQueued = false
  if (savePanesTimer) clearTimeout(savePanesTimer)
  savePanesTimer = null
  if (restoringDepth > 0) {
    persistDuringRestore(useAppStore.getState().panes)
    return
  }
  const panes = pendingPanes
  pendingPanes = null
  if (!panes) return
  lastSavedKey = structuralKey(panes)
  const snaps = toPaneSnapshots(panes)
  if (blockedSnapshots) {
    const open = new Set(snaps.map(snapshotId))
    snaps.push(...blockedSnapshots.filter((s) => !open.has(snapshotId(s))))
  }
  void workspaceApi.savePanes(snaps)
}

// Mudança estrutural (abrir, fechar, wake/dormant, paneId novo) grava no mesmo
// tick: um kill -9 150ms depois de abrir a aba não pode perdê-la. Várias no mesmo
// tick viram um save só. Rajada de metadado segue no debounce de 500ms.
function schedulePersist(panes: ActivePane[]): void {
  if (restoringDepth > 0) {
    persistDuringRestore(panes)
    return
  }
  pendingPanes = panes
  if (flushQueued) return
  if (structuralKey(panes) !== lastSavedKey) {
    flushQueued = true
    queueMicrotask(flushPersist)
    return
  }
  if (savePanesTimer) clearTimeout(savePanesTimer)
  savePanesTimer = setTimeout(flushPersist, 500)
}

function keepPaneOfFailedResume(snap: PaneSnapshot, error: string | null): void {
  const cc = snapshotId(snap)
  if (error === null || resuming.has(cc)) return
  const { panes } = useAppStore.getState()
  if (panes.some((p) => paneRestoreId(p) === cc)) return
  const pane = dormantPaneFromSnapshot(snap, snap.paneId ?? newPaneId(), error)
  useAppStore.setState((s) => ({ panes: [...s.panes, pane] }))
  schedulePersist(useAppStore.getState().panes)
}

async function restoreCodexPane(snap: Extract<PaneSnapshot, { provider: 'codex' }>): Promise<void> {
  const session = await sessionsApi.resumeCodex(snap.codexSessionId, 'workspace')
  const { repo, projectName, projectIcon, projectColor, paneId } = snap
  const pane: ActivePane = {
    paneId: paneId ?? newPaneId(),
    repo,
    projectName,
    projectIcon,
    projectColor: projectColor ?? null,
    mode: session.codexNative ? 'chat' : 'terminal',
    session,
  }
  useAppStore.setState((s) =>
    s.panes.some((p) => p.session.id === session.id)
      ? s
      : { panes: [...s.panes, recoverInterruptedResume(pane)] },
  )
  schedulePersist(useAppStore.getState().panes)
  void useAppStore.getState().refreshLiveSessions()
}

// Limit concurrent PTY starts. Failed resumes stay in the layout for retry.
// Only Claude can start a fresh conversation when its transcript is missing.
async function restoreFromSnapshots(
  snapshots: PaneSnapshot[],
  resume: AppState['resumeSession'],
  open: AppState['openSession'],
  limit = 4,
): Promise<{ snap: PaneSnapshot; error: string }[]> {
  const failed: { snap: PaneSnapshot; error: string }[] = []
  const queue = [...snapshots]
  async function worker(): Promise<void> {
    let snap = queue.shift()
    while (snap) {
      const current = snap
      let resumable = false
      if (closedDuringRestore(current)) {
        snap = queue.shift()
        continue
      }
      try {
        if (current.provider === 'codex') {
          resumable = true
          await restoreCodexPane(current)
        } else if (await sessionsApi.isResumable(current.ccSessionId)) {
          resumable = true
          await resume(
            current.repo,
            current.projectName,
            current.projectIcon,
            current.projectColor ?? null,
            current.ccSessionId,
            current.paneId,
          )
        } else {
          const newId = await open(
            current.repo,
            current.projectName,
            current.projectIcon,
            current.projectColor ?? null,
            current.paneId,
          )
          // Marcada como mãe antes da 1ª mensagem: a conversa nova herda o pin.
          if (current.ccSessionId && newId)
            void motherPinsApi
              .inherit({ fromKey: current.ccSessionId, sessionId: newId })
              .catch((err: unknown) => console.warn('[mother-pins] inherit failed', err))
        }
        // Fechada com o spawn em voo: o processo fica em background, como no closePane.
        if (current.paneId && closedDuringRestore(current)) {
          const paneId = current.paneId
          useAppStore.setState((s) => ({ panes: s.panes.filter((p) => p.paneId !== paneId) }))
          schedulePersist(useAppStore.getState().panes)
        }
      } catch (err) {
        // Pane individual não restaurável — segue restaurando as outras. Sem
        // transcript (spawn falhou) não há o que retomar depois: segue fora.
        if (resumable) failed.push({ snap: current, error: ipcErrorMessage(err) })
      }
      snap = queue.shift()
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, snapshots.length) }, worker))
  return failed
}

// Reconstrói uma ActivePane a partir de uma sessão LIVE da lista global. Como o
// item vem de runningIds() (PTY viva no main), abrir = RE-ATTACH: criamos a pane
// apontando pro session.id existente e o Terminal replica o backlog. NÃO fazemos
// spawn/resume — isso criaria um segundo processo claude pra mesma conversa.

// A Session que o <Terminal/> pede, derivada de uma sessão LIVE. Exportada
// porque nem todo terminal nasce de uma pane: o quick look da equipe monta um
// <Terminal/> em janela, anexado à MESMA PTY, sem criar pane nenhuma.
export function sessionFromLiveSession(
  item: LiveSessionCore & { lastActivityAt?: number | null },
  paneId: string | null,
): Session {
  return {
    id: item.id,
    repoId: item.repo?.id ?? null,
    // O Codex vem com ccSessionId = sessions.id (chave do batch global), não um id
    // nativo: copiado, a pane viraria "claude" — watch de transcript, baton e um
    // restore que sobe claude no lugar dela.
    ccSessionId: providerSupports(item.provider).resume ? item.ccSessionId : null,
    title: item.title ?? item.name,
    titleSource: item.titleSource ?? null,
    paneId,
    status: 'running',
    startedAt: item.lastActivityAt ?? Date.now(),
    endedAt: null,
    provider: item.provider,
    ...(item.codexNative ? { codexNative: true } : {}),
  }
}

// A pane já exibe esta sessão viva? Sessão sem id nativo (Codex) tem pane com
// ccSessionId null e item da lista com ccSessionId = sessions.id: casa pelo id.
function paneShowsLive(pane: ActivePane, item: LiveSessionInfo): boolean {
  return pane.session.id === item.id || pane.session.ccSessionId === item.ccSessionId
}

function paneFromLiveSession(item: LiveSessionInfo, paneId: string): ActivePane {
  return recoverInterruptedResume({
    paneId,
    session: sessionFromLiveSession(item, paneId),
    repo: item.repo,
    projectName: item.projectName,
    projectIcon: item.projectIcon,
    projectColor: item.projectColor,
    mode: item.codexNative
      ? 'chat'
      : item.provider !== 'codex' && providerSupports(item.provider).chatView
        ? readPaneMode(item.ccSessionId)
        : 'terminal',
  })
}

// Recarregar o renderer (ErrorBoundary, reload da janela) roda o restore de novo
// com as PTYs do main ainda vivas: a aba salva cuja sessão segue rodando
// re-attacha (mesmo paneId, pro layout bater); só as demais sobem processo.
// Sem isto, cada reload subia mais um claude e deixava o anterior órfão.
function splitLiveSnapshots(
  snapshots: PaneSnapshot[],
  live: LiveSessionInfo[],
): { attached: ActivePane[]; rest: PaneSnapshot[] } {
  const attached: ActivePane[] = []
  const rest: PaneSnapshot[] = []
  const seenCodex = new Set<string>()
  for (const snap of snapshots) {
    if (snap.provider === 'codex') {
      if (seenCodex.has(snap.codexSessionId)) continue
      seenCodex.add(snap.codexSessionId)
    }
    const item = live.find((l) =>
      snap.provider === 'codex'
        ? l.provider === 'codex' && l.id === snap.codexSessionId
        : l.provider !== 'codex' && l.ccSessionId === snap.ccSessionId,
    )
    if (item) attached.push(paneFromLiveSession(item, snap.paneId ?? newPaneId()))
    else rest.push(snap)
  }
  return { attached, rest }
}

// Lazy restore: das abas sem PTY viva, quais sobem processo agora. Eager = plano
// do main (handoff ativo, pref) + a pane ativa do layout + sem transcript (vira
// sessão nova, como sempre). O resto volta dormant. Plano indisponível = tudo
// eager, o comportamento de antes.
async function splitDormantSnapshots(
  snapshots: PaneSnapshot[],
  dockLayout: string | null,
  lazy: boolean,
): Promise<{ eager: PaneSnapshot[]; dormant: PaneSnapshot[] }> {
  if (!lazy) return { eager: snapshots, dormant: [] }
  if (snapshots.length === 0) return { eager: [], dormant: [] }
  // The lazy plan and transcript check are keyed by Claude IDs only.
  const claudeIds = snapshots.flatMap((s) => (s.provider === 'codex' ? [] : [s.ccSessionId]))
  if (!claudeIds.length) return { eager: snapshots, dormant: [] }
  const plan = await sessionsApi.restorePlan(claudeIds).catch(() => null)
  if (!plan || plan.mode === 'eager') return { eager: snapshots, dormant: [] }
  const eagerCc = new Set(plan.eagerCcSessionIds)
  const activePaneId = activePaneIdFromLayout(dockLayout)
  const eager: PaneSnapshot[] = []
  const candidates: Exclude<PaneSnapshot, { provider: 'codex' }>[] = []
  for (const snap of snapshots) {
    if (
      snap.provider === 'codex' ||
      eagerCc.has(snap.ccSessionId) ||
      (activePaneId && snap.paneId === activePaneId)
    )
      eager.push(snap)
    else candidates.push(snap)
  }
  const resumable = await Promise.all(
    candidates.map((s) => sessionsApi.isResumable(s.ccSessionId).catch(() => false)),
  )
  const dormant: PaneSnapshot[] = []
  candidates.forEach((snap, i) => (resumable[i] ? dormant : eager).push(snap))
  return { eager, dormant }
}

interface AppState {
  area: Area
  activeProjectId: string | null
  sidebarCollapsed: boolean
  panes: ActivePane[]
  // Todas as sessões vivas (PTYs no main), atualizadas pelo stream global. Dono
  // único da assinatura — strip e overlay só leem. Snapshot via listLiveGlobal,
  // merge incremental via onGlobalActivity, refetch nas mutações de pane.
  liveSessions: LiveSessionInfo[]
  restoreBlocked: boolean
  // true quando o fluxo de restore terminou (ou não havia nada a restaurar, ou
  // ficou bloqueado).
  restoreComplete: boolean
  // Pref sessions.lazyRestore, lida uma vez no restore e congelada para o processo
  // (vale a partir do próximo boot). null = ainda não lida. Fora do true o renderer
  // se comporta como antes da feature: tudo eager, sem espelho, sem wake por ativação.
  lazyRestore: boolean | null
  // Layout do dockview a aplicar (api.fromJSON) UMA vez, após as panes do restore
  // existirem no store. O AppShell consome e chama clearPendingLayout.
  pendingLayout: string | null
  // Pedido de foco num painel existente (clique simples na lista de sessões). O
  // AppShell consome (api.getPanel(id)?.focus()) e chama clearFocusPane.
  focusPaneId: string | null
  // Pedido de montagem de grade imperativa (multi-seleção "abrir N em grade"). O
  // AppShell consome quando todas as panes listadas existem, monta linhas×colunas
  // via addPanel e chama clearGridRequest. paneIds na ordem desejada da grade.
  gridRequest: string[] | null

  setArea: (area: Area) => void
  toggleSidebar: () => void
  setSidebarCollapsed: (collapsed: boolean) => void
  initActiveProject: () => Promise<void>
  restoreWorkspace: () => Promise<void>
  // Re-attacha às PTYs vivas; das demais só sobem processo as eager (plano do
  // main + pane ativa do layout + sem transcript). O resto volta dormant.
  restoreSnapshots: (snapshots: PaneSnapshot[], dockLayout?: string | null) => Promise<void>
  retryRestore: () => Promise<void>
  clearPendingLayout: () => void
  clearFocusPane: () => void
  clearGridRequest: () => void
  setActiveProject: (id: string | null) => void
  openSession: (
    repo: Repo | null,
    projectName: string | null,
    projectIcon: string | null,
    projectColor: string | null,
    paneId?: string,
    options?: OpenSessionOptions,
    // Retorna o id da sessão criada. Callers existentes ignoram o retorno; o fluxo
    // de handoff usa pra marcar mark-running com o childSessionId.
  ) => Promise<string>
  // Spawna uma sessão SEM abrir pane/xterm (usado pelo handoff: a filha sobe em
  // background e aparece só no liveSessions/rollup). Retorna o id da sessão criada.
  // Aceita permissionMode/disallowedTools repassados ao spawn (o main valida).
  spawnSessionBackground: (input: {
    repoId?: string | null
    name?: string
    featureId?: string
    initialCommand?: string
    // Prompt posicional entregue no comando de spawn (auto-submit do 1º turno).
    initialPrompt?: string
    systemPromptText?: string
    permissionMode?: PermissionMode
    disallowedTools?: string[]
    // Filha de handoff: o main fixa o título (alias = endereço do peer) e passa
    // `--settings crossSessionInbound=accept` só nessa sessão.
    handoffChild?: boolean
    handoffId?: string
    // Controles do diálogo de spawn (sessão criada no mapa, sem aba).
    codexNative?: boolean
    codexEffort?: string
    codexAutoReview?: boolean
    model?: string
    effort?: EffortLevel
    advisorModel?: AdvisorModel
    provider?: AgentProviderId
  }) => Promise<string>
  // Sessão avulsa: spawn sem repo (cwd = scratch dir do backend).
  openQuickSession: (provider: AgentProviderId) => Promise<void>
  openSiblingSession: (pane: ActivePane) => Promise<string>
  resumeCodexFromHistory: (id: string) => Promise<void>
  resumeSession: (
    repo: Repo | null,
    projectName: string | null,
    projectIcon: string | null,
    projectColor: string | null,
    ccSessionId: string,
    paneId?: string,
  ) => Promise<void>
  closePane: (paneId: string) => void
  // Retoma a pane dormant no lugar (mesmo paneId). Devolve o sessions.id novo, ou
  // null se não deu. Idempotente: pane já acordada devolve o id atual.
  wakeDormantPane: (paneId: string) => Promise<string | null>
  // Alterna/define o display da pane (terminal ⇄ chat) e lembra por sessão.
  setPaneMode: (paneId: string, mode: PaneMode) => void
  // O terminal da aba nascida em segundo plano montou: a marca já cumpriu o papel.
  clearPaneBackground: (paneId: string) => void
  // Encerramento com undo: some da UI na hora, toast "Desfazer" por ~5s; o kill
  // efetivo da PTY só dispara quando a janela expira. `immediate: true` pula a
  // janela de undo e mata na hora (ex.: Reabrir uma sessão já exited — não há
  // o que desfazer e o toast só confundiria). `linkedChild` só troca o texto do
  // toast: a filha encerrada segue vinculada à mãe e retomável.
  endSession: (sessionId: string, opts?: { immediate?: boolean; linkedChild?: boolean }) => void
  // Desfazer dentro da janela: cancela o kill agendado e restaura pane/chip.
  undoEndSession: (sessionId: string) => void
  // Clique simples na lista: foca a pane se já exibida; senão resume/abre (sem
  // destruir as panes existentes) e vai pra área de projetos.
  // background: cria a aba sem levar o usuário até ela (area e foco ficam como estão).
  focusOrOpenSession: (item: LiveSessionInfo, opts?: { background?: boolean }) => Promise<void>
  // Multi-seleção: garante as N selecionadas em panes, substitui a view por
  // exatamente essas N e monta a grade (via gridRequest), indo pra projetos.
  openSessionsInGrid: (items: LiveSessionInfo[]) => Promise<void>
  // Assina (snapshot + stream) e desassina o conjunto de sessões vivas. Chamados
  // uma vez no mount/unmount do AppShell.
  startLiveWatch: () => Promise<void>
  stopLiveWatch: () => void
  // Re-busca o snapshot de sessões vivas (entrada/saída de sessão). Preserva o
  // status mais fresco já recebido pelo stream pra entradas que persistem.
  refreshLiveSessions: () => Promise<void>
  // Inicia a mãe da Room (room:start-mother). O main só avisa room:changed, então
  // o snapshot vivo é refeito aqui antes de voltar — sem isso o Peek abria sobre
  // uma sessão ausente de liveSessions e fechava na hora.
  startMother: (input: StartMotherInput) => Promise<StartMotherResult>
}

export const useAppStore = create<AppState>((set, get) => ({
  // Boot abre na Home (status geral); o painel de terminais fica montado oculto
  // no AppShell, então o restore de panes segue funcionando em background.
  area: 'overview',
  activeProjectId: null,
  sidebarCollapsed: readSidebarCollapsed(),
  panes: [],
  liveSessions: [],
  restoreBlocked: false,
  restoreComplete: false,
  lazyRestore: null,
  pendingLayout: null,
  focusPaneId: null,
  gridRequest: null,

  setArea: (area) => set({ area }),

  toggleSidebar: () => {
    const next = !get().sidebarCollapsed
    writeSidebarCollapsed(next)
    set({ sidebarCollapsed: next })
  },

  setSidebarCollapsed: (collapsed) => {
    writeSidebarCollapsed(collapsed)
    set({ sidebarCollapsed: collapsed })
  },

  initActiveProject: async () => {
    const id = await workspaceApi.getActive()
    set({ activeProjectId: id })
  },

  restoreWorkspace: async () => {
    if (restoreStarted) return
    restoreStarted = true
    const release = holdPersist()
    let restoring: Promise<void>
    let dockLayout: string | null
    let openPanes: PaneSnapshot[]
    try {
      await loadLazyRestore()
      const boot = await workspaceApi.getBootState()
      openPanes = boot.openPanes
      dockLayout = boot.dockLayout
      if (openPanes.length === 0) {
        set({ restoreComplete: true })
        void collectDraftGarbage()
        return
      }

      // Shutdown gracioso: confiamos no estado salvo e restauramos direto.
      // Crash com >=2 tentativas seguidas: provável crash-loop — não auto-restaura,
      // expõe banner pra o usuário decidir.
      const manualOnly = !boot.cleanShutdown && boot.restoreAttempts >= 2
      if (manualOnly) {
        blockedSnapshots = openPanes
        set({ restoreBlocked: true, restoreComplete: true })
        return
      }

      if (!boot.cleanShutdown) await workspaceApi.bumpRestoreAttempts()
      // pendingLayout só com paneId em comum com o open_panes (ver layoutToRestore);
      // snapshots antigos e layout descasado caem no addPanel padrão.
      const layout = layoutToRestore(dockLayout, openPanes)
      if (layout) set({ pendingLayout: layout })
      // restoreSnapshots segura o persist por conta própria (síncrono, antes do
      // primeiro await): soltar o daqui depois de chamá-lo não abre janela.
      restoring = get().restoreSnapshots(openPanes, dockLayout)
    } finally {
      release()
    }
    await restoring
    await workspaceApi.resetRestoreAttempts()
    set({ restoreComplete: true })
    void collectDraftGarbage()
  },

  retryRestore: async () => {
    const release = holdPersist()
    let restoring: Promise<void>
    try {
      const { openPanes, dockLayout } = await workspaceApi.getBootState()
      blockedSnapshots = null
      set({ restoreBlocked: false })
      const layout = layoutToRestore(dockLayout, openPanes)
      if (layout) set({ pendingLayout: layout })
      restoring = get().restoreSnapshots(openPanes, dockLayout)
    } finally {
      release()
    }
    await restoring
    await workspaceApi.resetRestoreAttempts()
    void collectDraftGarbage()
  },

  restoreSnapshots: async (rawSnapshots, dockLayout = null) => {
    const { snapshots, generated } = withStablePaneIds(rawSnapshots)
    // Com ou sem a pref, as panes entram uma a uma: o save delas fica para o fim,
    // com o conjunto final, senão um kill no meio deixa no open_panes só as já
    // restauradas. Ação do usuário no meio grava na hora (ver persistDuringRestore).
    return withPersistDeferred(snapshots, async () => {
      const lazy = await loadLazyRestore()
      const live = await sessionsApi.listLiveGlobal().catch(() => [])
      const { attached, rest } = splitLiveSnapshots(snapshots, live)
      const fresh = attached.filter((a) => !get().panes.some((p) => p.session.id === a.session.id))
      if (fresh.length) {
        set((s) => ({ panes: [...s.panes, ...fresh] }))
        schedulePersist(get().panes)
      }
      const { eager, dormant } = await splitDormantSnapshots(rest, dockLayout, lazy)
      // Dormant só entram DEPOIS das eager: o AppShell arma o fallback de 1,5s do
      // layout quando a primeira pane do layout aparece. Com as dormant em t0, uma
      // eager lenta perdia o lugar no layout.
      const failed = await restoreFromSnapshots(eager, get().resumeSession, get().openSession)
      // Resume/wake em voo da mesma conversa (switcher, wake do main) já vai pôr a
      // pane viva: a dormant seria uma segunda aba dela.
      const inflight = new Map(resuming)
      const known = new Set([...get().panes.map(paneRestoreId), ...inflight.keys(), ...wakingCc])
      const candidates = [
        ...failed,
        ...dormant.map((snap) => ({ snap, error: undefined as string | undefined })),
      ]
      const sleeping = candidates
        .filter(({ snap }) => !known.has(snapshotId(snap)) && !closedDuringRestore(snap))
        .map(({ snap, error }) => dormantPaneFromSnapshot(snap, snap.paneId ?? newPaneId(), error))
      if (sleeping.length) {
        set((s) => ({ panes: [...s.panes, ...sleeping] }))
        schedulePersist(get().panes)
      }
      // O resume em voo que fez a pane ser pulada pode falhar, e aí ninguém a põe:
      // o open_panes ficaria sem ela. Se falhar, ela volta dormant com o erro (com a
      // pref desligada também, como a eager que falha). Sem esperar aqui: um resume
      // lento não segura o restore nem o save do fim.
      for (const { snap } of candidates) {
        const outcome = inflight.get(snapshotId(snap))
        if (outcome) void outcome.then((error) => keepPaneOfFailedResume(snap, error))
      }
      // paneIds gerados agora precisam chegar ao open_panes mesmo se nenhuma pane
      // nova entrou acima (ex.: todas re-attachadas): é a chave do rascunho.
      if (generated) schedulePersist(get().panes)
    })
  },

  clearPendingLayout: () => set({ pendingLayout: null }),
  clearFocusPane: () => set({ focusPaneId: null }),
  clearGridRequest: () => set({ gridRequest: null }),

  setActiveProject: (id) => {
    set({ activeProjectId: id })
    void workspaceApi.setActive(id)
  },

  openSession: async (
    repo,
    projectName,
    projectIcon,
    projectColor,
    paneId,
    options = { provider: 'claude' },
  ) => {
    const { paneMode, ...spawn } = options
    const chosenMode = spawn.codexNative
      ? 'chat'
      : spawn.provider !== 'codex' && providerSupports(spawn.provider).chatView
        ? paneMode
        : 'terminal'
    // O spawn do processo acontece aqui, no clique — não no mount do Terminal.
    // Assim StrictMode (mount duplo do effect) não dispara dois processos claude.
    const session = await sessionsApi.spawn({ repoId: repo?.id ?? null, ...spawn })
    const codexPermission = spawn.permissionMode === 'plan' ? 'plan' : 'default'
    set((s) => ({
      panes: [
        ...s.panes,
        {
          paneId: paneId ?? newPaneId(),
          session,
          repo,
          projectName,
          projectIcon,
          projectColor,
          mode: chosenMode ?? readPaneMode(session.ccSessionId ?? null),
          codexPermission: spawn.provider === 'codex' ? codexPermission : undefined,
        },
      ],
    }))
    if (chosenMode) writePaneMode(session.ccSessionId ?? null, chosenMode)
    // Vínculo recém-criado: o índice reverso (chip do header) sabe na hora, sem
    // esperar o hydrate — que só conhece sessões já persistidas.
    if (spawn.featureId) useSessionFeatureStore.getState().note(session.id, spawn.featureId)
    schedulePersist(get().panes)
    void get().refreshLiveSessions()
    return session.id
  },

  spawnSessionBackground: async (input) => {
    // Sem set(panes): a PTY sobe no main e o watch global a adiciona ao
    // liveSessions sozinho. refreshLiveSessions adianta a aparição no rollup.
    const session = await sessionsApi.spawn({
      repoId: input.repoId ?? null,
      name: input.name,
      featureId: input.featureId,
      initialCommand: input.initialCommand,
      initialPrompt: input.initialPrompt,
      systemPromptText: input.systemPromptText,
      permissionMode: input.permissionMode,
      disallowedTools: input.disallowedTools,
      handoffChild: input.handoffChild,
      handoffId: input.handoffId,
      codexNative: input.codexNative,
      codexEffort: input.codexEffort,
      codexAutoReview: input.codexAutoReview,
      model: input.model,
      effort: input.effort,
      advisorModel: input.advisorModel,
      provider: input.provider,
    })
    if (input.featureId) useSessionFeatureStore.getState().note(session.id, input.featureId)
    void get().refreshLiveSessions()
    return session.id
  },

  // Nova aba, divisão ou reabertura mantém a CLI da pane ativa. Sem a
  // permissão original, a sessão irmã do Codex inicia somente em leitura.
  openSiblingSession: (pane) => {
    const options: OpenSessionOptions | undefined =
      pane.session.provider === 'codex'
        ? {
            provider: 'codex',
            ...(pane.session.codexNative ? { codexNative: true } : {}),
            permissionMode: pane.codexPermission ?? 'plan',
          }
        : undefined
    return get().openSession(
      pane.repo,
      pane.projectName,
      pane.projectIcon,
      pane.projectColor,
      undefined,
      options,
    )
  },

  openQuickSession: async (provider) => {
    await get().openSession(null, null, null, null, undefined, { provider })
  },

  resumeCodexFromHistory: async (id) => {
    const sleeping = get().panes.find(
      (p) => p.dormant && p.session.provider === 'codex' && paneRestoreId(p) === id,
    )
    if (sleeping) {
      set({ focusPaneId: sleeping.paneId, area: 'projects' })
      await get().wakeDormantPane(sleeping.paneId)
      return
    }
    const session = await sessionsApi.resumeCodex(id)
    await get().refreshLiveSessions()
    const item = get().liveSessions.find((s) => s.id === session.id)
    if (!item) throw new Error('Confira se o Codex iniciou na lista de sessões.')
    await get().focusOrOpenSession(item)
  },

  resumeSession: async (repo, projectName, projectIcon, projectColor, ccSessionId, paneId) => {
    // Já existe a aba dormindo desta conversa: acorda ELA (foco + wake), nunca uma
    // segunda pane para o mesmo cc.
    const sleeping = get().panes.find((p) => p.dormant && p.session.ccSessionId === ccSessionId)
    if (sleeping) {
      set({ focusPaneId: sleeping.paneId, area: 'projects' })
      await get().wakeDormantPane(sleeping.paneId)
      return
    }
    // Já há uma pane com essa sessão aberta? Não duplicar.
    if (get().panes.some((p) => p.session.ccSessionId === ccSessionId)) return
    // Resume em voo da mesma conversa: este segue o desfecho dele. Se ele falhar,
    // quem chamou (o restore) recebe o erro e a aba volta dormant em vez de sumir.
    const inflight = resuming.get(ccSessionId)
    if (inflight) {
      const error = await inflight
      if (error !== null) throw new Error(error)
      return
    }
    // Reservado de forma síncrona antes do await pra fechar a corrida.
    let settle!: (error: string | null) => void
    resuming.set(ccSessionId, new Promise((resolve) => (settle = resolve)))
    try {
      const { session, reattached } = await sessionsApi.resume({
        repoId: repo?.id ?? null,
        ccSessionId,
      })
      if (reattached) cancelPendingEnd(session.id)
      set((s) => ({
        panes: [
          ...s.panes,
          {
            paneId: paneId ?? newPaneId(),
            session,
            repo,
            projectName,
            projectIcon,
            projectColor,
            mode: readPaneMode(ccSessionId),
          },
        ],
      }))
      schedulePersist(get().panes)
      void get().refreshLiveSessions()
      settle(null)
    } catch (err) {
      settle(ipcErrorMessage(err))
      throw err
    } finally {
      resuming.delete(ccSessionId)
    }
  },

  setPaneMode: (paneId, mode) => {
    if (get().panes.find((p) => p.paneId === paneId)?.session.codexNative) return
    set((s) => ({
      panes: s.panes.map((p) => (p.paneId === paneId ? { ...p, mode } : p)),
    }))
    const pane = get().panes.find((p) => p.paneId === paneId)
    writePaneMode(pane?.session.ccSessionId ?? null, mode)
  },

  clearPaneBackground: (paneId) => {
    set((s) => ({
      panes: s.panes.map((p) => {
        if (p.paneId !== paneId || !p.background) return p
        const { background: _background, ...rest } = p
        return rest
      }),
    }))
  },

  wakeDormantPane: (paneId) => {
    const inflight = wakes.get(paneId)
    if (inflight) return inflight
    const pane = get().panes.find((p) => p.paneId === paneId)
    if (!pane?.dormant) return Promise.resolve(pane ? pane.session.id : null)
    const restoreId = paneRestoreId(pane)
    if (!restoreId) return Promise.resolve(null)
    const run = (async () => {
      try {
        // A guarda do main devolve a sessão existente se a PTY desse cc já vive.
        const { session, reattached } =
          pane.session.provider === 'codex'
            ? { session: await sessionsApi.resumeCodex(restoreId, 'workspace'), reattached: false }
            : await sessionsApi.resume({
                repoId: pane.repo?.id ?? null,
                ccSessionId: restoreId,
                fromHibernation: pane.dormantReason === 'hibernated',
              })
        if (reattached) cancelPendingEnd(session.id)
        if (endedWhileWaking.delete(paneId)) {
          // Encerrada com o wake em voo: o processo que este wake subiu morre. Uma
          // sessão que a guarda do main re-anexou (já vivia antes) não é nossa.
          if (!reattached) void sessionsApi.kill(session.id)
          return null
        }
        adoptLiveSession(paneId, session)
        return isInterruptedCodexResume(session.id) ? null : session.id
      } catch (err) {
        const message = ipcErrorMessage(err)
        // A pane com erro de restore mostra o motivo novo no lugar do antigo.
        set((s) => ({
          panes: s.panes.map((p) =>
            p.paneId === paneId && p.dormant && p.restoreError
              ? { ...p, restoreError: message }
              : p,
          ),
        }))
        showToast({ title: 'Não deu para retomar a sessão', body: message })
        return null
      } finally {
        wakes.delete(paneId)
        wakingCc.delete(restoreId)
        endedWhileWaking.delete(paneId)
      }
    })()
    wakes.set(paneId, run)
    wakingCc.add(restoreId)
    return run
  },

  // Detach, NÃO mata: só tira da view + persiste. A PTY sobrevive no main
  // (background). Kill explícito é endSession. Pane viva: o rascunho fica (a
  // conversa segue e reabri-la pela lista o herda — adoptDraftInto); sai no
  // Encerrar confirmado ou pelo GC. Pane dormant: o rascunho fica durante a
  // janela do Desfazer (que devolve a MESMA pane, e com ela 'pane:<id>') e só é
  // apagado quando a janela expira sem desfazer.
  closePane: (paneId) => {
    const closed = get().panes.find((p) => p.paneId === paneId)
    closeDuringRestore(paneId, closed?.session.ccSessionId ?? null)
    set((s) => ({ panes: s.panes.filter((p) => p.paneId !== paneId) }))
    schedulePersist(get().panes)
    void get().refreshLiveSessions()
    if (!closed) return
    if (!closed.dormant) void sessionsApi.paneClosed(closed.session.id)
    const cancelExpiry = closed.dormant ? scheduleDraftExpiry(paneId) : () => {}
    const running = !closed.dormant && !hasSessionExited(closed.session.id)
    showToast({
      // Aba dormindo ou de PTY que já saiu não tem processo: ali "segue rodando"
      // seria mentira.
      title: running ? 'Aba fechada · a sessão segue rodando' : 'Aba fechada',
      body: closed.session.title ?? closed.repo?.label ?? undefined,
      actionLabel: 'Desfazer',
      onAction: () => {
        cancelExpiry()
        const cc = closed.session.ccSessionId
        restoreClosedPanes.delete(paneId)
        if (cc) restoreClosedCc.delete(cc)
        set((s) =>
          s.panes.some(
            (p) =>
              p.paneId === paneId ||
              p.session.id === closed.session.id ||
              (cc && p.session.ccSessionId === cc),
          )
            ? s
            : { panes: [...s.panes, recoverInterruptedResume(closed)] },
        )
        schedulePersist(get().panes)
      },
      durationMs: END_UNDO_MS,
    })
  },

  endSession: (sessionId, opts) => {
    // Pane dormant não tem processo: encerrar é só tirá-la, sem IPC com o id sintético.
    if (isDormantSessionId(sessionId)) {
      const pane = get().panes.find((p) => p.session.id === sessionId)
      if (pane && wakes.has(pane.paneId)) endedWhileWaking.add(pane.paneId)
      set((s) => ({ panes: s.panes.filter((p) => p.session.id !== sessionId) }))
      schedulePersist(get().panes)
      return
    }
    if (opts?.immediate) {
      // Sem janela de undo: mata direto. Cancela um pending anterior se houver,
      // pra não disparar um segundo kill quando o timer expirar.
      const pending = pendingEnds.get(sessionId)
      if (pending) {
        clearTimeout(pending.timer)
        pendingEnds.delete(sessionId)
      }
      set((s) => ({
        panes: s.panes.filter((p) => p.session.id !== sessionId),
        liveSessions: s.liveSessions.filter((x) => x.id !== sessionId),
      }))
      schedulePersist(get().panes)
      void sessionsApi.kill(sessionId)
      void get().refreshLiveSessions()
      return
    }
    if (pendingEnds.has(sessionId)) return
    const pane = get().panes.find((p) => p.session.id === sessionId) ?? null
    const live = get().liveSessions.find((x) => x.id === sessionId) ?? null
    // Remoção otimista: pane e chip somem já; a PTY segue viva durante a janela
    // de undo (o refresh filtra pendingEnds pra ela não reaparecer na corrida).
    set((s) => ({
      panes: s.panes.filter((p) => p.session.id !== sessionId),
      liveSessions: s.liveSessions.filter((x) => x.id !== sessionId),
    }))
    schedulePersist(get().panes)
    // Só neste ramo (com Desfazer): o `immediate` é o Reabrir, que segue com a conversa.
    markEndedByUser(sessionId, true)
    // Kill só depois do toast sumir (graça): ver comentário em END_KILL_GRACE_MS.
    const timer = setTimeout(() => {
      pendingEnds.delete(sessionId)
      // Fim definitivo: kill + rascunhos da conversa. (O caminho `immediate` não
      // apaga rascunho: é o Reabrir, que segue com a conversa.)
      void killAndClearDrafts(sessionId, pane, live)
      void get().refreshLiveSessions()
    }, END_UNDO_MS + END_KILL_GRACE_MS)
    const name = live ? liveSessionLabel(live) : pane?.session.title
    const toastId = showToast({
      title: opts?.linkedChild ? 'Filha encerrada · segue vinculada à mãe' : 'Sessão encerrada',
      body: name ?? undefined,
      actionLabel: 'Desfazer',
      onAction: () => get().undoEndSession(sessionId),
      durationMs: END_UNDO_MS,
    })
    pendingEnds.set(sessionId, { timer, pane, live, toastId })
  },

  undoEndSession: (sessionId) => {
    const pending = pendingEnds.get(sessionId)
    if (!pending) {
      // Janela expirou (kill já disparou/em voo). Não fingir sucesso em
      // silêncio — o usuário clicou "Desfazer" e precisa saber que não deu.
      showToast({ title: 'Tarde demais para desfazer', body: 'A sessão já foi encerrada.' })
      return
    }
    clearTimeout(pending.timer)
    pendingEnds.delete(sessionId)
    // Nada foi morto: desfazer não deixa marca.
    markEndedByUser(sessionId, false)
    set((s) => ({
      // Não duplica se algo (ex: focusOrOpenSession) já recriou a pane no meio.
      panes:
        pending.pane && !s.panes.some((p) => p.session.id === sessionId)
          ? [...s.panes, recoverInterruptedResume(pending.pane)]
          : s.panes,
      liveSessions:
        pending.live &&
        !hasSessionExited(sessionId) &&
        !s.liveSessions.some((x) => x.id === sessionId)
          ? [...s.liveSessions, pending.live]
          : s.liveSessions,
    }))
    schedulePersist(get().panes)
    // A sessão ficou fora da lista durante a janela: o batch que mudou o status
    // dela foi descartado e o main não repete batch igual. O refresh abaixo a
    // encontra já reinserida e preserva a cópia antiga: só assinar de novo reenvia.
    if (pending.live && liveWatchStarted) sessionsApi.watchGlobalActivity()
    void get().refreshLiveSessions()
  },

  focusOrOpenSession: async (item, opts) => {
    const background = opts?.background === true
    const existing = get().panes.find((p) => paneShowsLive(p, item))
    if (existing) {
      if (background) return
      set({ focusPaneId: existing.paneId, area: 'projects' })
      if (existing.dormant) await get().wakeDormantPane(existing.paneId)
      return
    }
    // Item da lista é sempre LIVE — re-attacha à PTY existente (sem segundo claude).
    const paneId = newPaneId()
    await adoptDraftInto(paneId, item.ccSessionId)
    // Algo abriu a mesma conversa durante a adoção: foca a que entrou.
    const opened = get().panes.find((p) => paneShowsLive(p, item))
    if (opened) {
      if (!background) set({ focusPaneId: opened.paneId, area: 'projects' })
      return
    }
    const live = paneFromLiveSession(item, paneId)
    const pane = background ? { ...live, background: true as const } : live
    set((s) => ({
      panes: [...s.panes, pane],
      ...(background ? {} : { area: 'projects' as const, focusPaneId: paneId }),
    }))
    schedulePersist(get().panes)
    void get().refreshLiveSessions()
  },

  openSessionsInGrid: async (items) => {
    // Items são sempre LIVE (runningIds). Reusa a pane se já exibida; senão
    // re-attacha à PTY viva. Substitui a view por exatamente as N selecionadas
    // (as não-selecionadas saem da view; PTY segue viva no main). gridRequest
    // dispara o arranjo em grade no AppShell. Date.now() é fixo no tick, então
    // desambiguamos o paneId com item.id (UUID único da sessão).
    // Pane nova (sem aba da conversa) herda o rascunho das panes fechadas dela.
    const fresh = new Map<string, string>()
    for (const item of items) {
      if (!get().panes.some((p) => paneShowsLive(p, item))) fresh.set(item.id, newPaneId())
    }
    await Promise.all(
      items
        .filter((item) => fresh.has(item.id))
        .map((item) => adoptDraftInto(fresh.get(item.id) as string, item.ccSessionId)),
    )
    const current = get().panes
    const wanted: ActivePane[] = items.map((item) => {
      const existing = current.find((p) => paneShowsLive(p, item))
      // Aba dormindo de uma sessão que já tem PTY viva: anexa no lugar, sem resume.
      if (existing?.dormant) return paneFromLiveSession(item, existing.paneId)
      return existing ?? paneFromLiveSession(item, fresh.get(item.id) ?? newPaneId())
    })
    // Dormindo fora da seleção fica: não tem processo no main, então tirá-la do
    // store (e do open_panes) perderia a conversa da restauração. O AppShell a
    // põe como aba inativa, fora da grade.
    const keptDormant = current.filter(
      (p) => p.dormant && !wanted.some((w) => w.paneId === p.paneId),
    )
    set({
      panes: [...wanted, ...keptDormant],
      area: 'projects',
      gridRequest: wanted.map((p) => p.paneId),
    })
    schedulePersist(get().panes)
    void get().refreshLiveSessions()
  },

  startLiveWatch: async () => {
    // StrictMode monta o effect 2x; só uma assinatura real (a outra é no-op).
    if (liveWatchStarted) return
    liveWatchStarted = true
    liveWatchCycle++
    // Antes do primeiro await: o main pode pedir wake assim que recebe o sync.
    offWakeRequest = sessionsApi.onWakeRequest((request) => void answerWakeRequest(request))
    offDormantBecameLive = sessionsApi.onDormantBecameLive(onDormantBecameLive)
    offHibernated = sessionsApi.onHibernated(onHibernated)
    offPtyExit = sessionsApi.onExit((e) => {
      exitedSessions.set(e.sessionId, e)
      if (e.codexResumeInterrupted && get().panes.some((p) => p.session.id === e.sessionId)) {
        set((s) => ({ panes: s.panes.map(recoverInterruptedResume) }))
        schedulePersist(get().panes)
      }
      void get().refreshLiveSessions()
    })
    offAutoTitled = sessionsApi.onAutoTitled((e) => {
      set((s) => {
        const next = reconcileLiveSessions(
          s.liveSessions,
          s.liveSessions.map((sess) =>
            sess.id === e.sessionId || (e.ccSessionId && sess.ccSessionId === e.ccSessionId)
              ? { ...sess, autoTitle: e.autoTitle, autoTitleSource: e.autoTitleSource }
              : sess,
          ),
        )
        return next === s.liveSessions ? s : { liveSessions: next }
      })
    })
    offRenamed = sessionsApi.onRenamed((e) => {
      set((s) => {
        const next = reconcileLiveSessions(
          s.liveSessions,
          s.liveSessions.map((sess) =>
            sess.id === e.sessionId
              ? { ...sess, title: e.title, titleSource: e.title ? 'manual' : null }
              : sess,
          ),
        )
        return next === s.liveSessions ? s : { liveSessions: next }
      })
    })
    offPaneCheck = sessionsApi.onPaneCheckRequest(answerPaneCheck)
    offOom = sessionsApi.onOom(onSessionOom)
    // Boot sem nenhuma pane não muda `panes`: o sync inicial sai daqui.
    syncDormantPanes(get().panes)
    const list = await sessionsApi.listLiveGlobal()
    set({ liveSessions: list })
    sessionsApi.watchGlobalActivity()
    offGlobalActivity = sessionsApi.onGlobalActivity((batch) => {
      // Devolver o próprio estado não notifica ninguém: batch sem novidade (a
      // maioria) deixa os assinantes de liveSessions quietos.
      set((s) => {
        const next = mergeGlobalActivity(s.liveSessions, batch)
        return next === s.liveSessions ? s : { liveSessions: next }
      })
    })
    // Sessão criada pela Room (mãe via room:start-mother, ou outro caminho) não
    // emite evento de sessão nova: o main só avisa room:changed. Sem refetch aqui,
    // a mãe não entrava em liveSessions e o Peek fechava na hora.
    offRoomChanged = roomApi.onChanged(() => {
      if (roomRefreshTimer) clearTimeout(roomRefreshTimer)
      roomRefreshTimer = setTimeout(() => {
        roomRefreshTimer = null
        void get().refreshLiveSessions()
      }, ROOM_REFRESH_DEBOUNCE_MS)
    })
  },

  stopLiveWatch: () => {
    if (offWakeRequest) {
      offWakeRequest()
      offWakeRequest = null
    }
    if (offDormantBecameLive) {
      offDormantBecameLive()
      offDormantBecameLive = null
    }
    if (offHibernated) {
      offHibernated()
      offHibernated = null
    }
    if (offRenamed) {
      offRenamed()
      offRenamed = null
    }
    if (offAutoTitled) {
      offAutoTitled()
      offAutoTitled = null
    }
    if (offPaneCheck) {
      offPaneCheck()
      offPaneCheck = null
    }
    if (offOom) {
      offOom()
      offOom = null
    }
    if (offGlobalActivity) {
      offGlobalActivity()
      offGlobalActivity = null
    }
    if (offPtyExit) {
      offPtyExit()
      offPtyExit = null
    }
    if (offRoomChanged) {
      offRoomChanged()
      offRoomChanged = null
    }
    if (roomRefreshTimer) {
      clearTimeout(roomRefreshTimer)
      roomRefreshTimer = null
    }
    sessionsApi.unwatchGlobalActivity()
    liveWatchStarted = false
    liveWatchCycle++
    lastDormantKey = null
    set({ liveSessions: [] })
  },

  refreshLiveSessions: async () => {
    // Só refetcha se o watch está ativo (evita popular fora do ciclo de vida).
    if (!liveWatchStarted) return
    const cycle = liveWatchCycle
    const list = (await sessionsApi.listLiveGlobal()).filter(
      // Sessões na janela de undo já sumiram da UI, mas a PTY ainda vive no main
      // — sem o filtro o snapshot as reintroduziria antes do kill agendado.
      (sess) => !pendingEnds.has(sess.id),
    )
    // O watch pode ter parado durante o await: a lista já foi esvaziada, e
    // reassinar abaixo religaria o stream no main. Se além de parar ele voltou,
    // esta resposta é mais velha que o snapshot do start novo.
    if (cycle !== liveWatchCycle) return
    // Preserva o status/atividade mais fresco do stream pras entradas que já
    // existiam — o snapshot pode estar atrás de um broadcast recente.
    const prev = new Map(get().liveSessions.map((s) => [s.ccSessionId, s]))
    const refreshed = list.map((sess) => {
      const p = prev.get(sess.ccSessionId)
      if (!p) return sess
      return {
        ...sess,
        status: p.status,
        // Anda junto com o status: os dois vêm do mesmo batch do stream.
        attentionReason: p.attentionReason,
        lastActivityAt: p.lastActivityAt ?? sess.lastActivityAt,
        lastText: p.lastText ?? sess.lastText,
        tokens: p.tokens ?? sess.tokens,
      }
    })
    // Snapshot igual ao que já está no store não acorda os assinantes da lista.
    set((s) => {
      const next = reconcileLiveSessions(s.liveSessions, refreshed)
      return next === s.liveSessions ? s : { liveSessions: next }
    })
    // O batch que saiu durante o fetch foi descartado para a sessão que só este
    // snapshot trouxe, e o main não repete batch igual: assinar de novo reenvia.
    const broughtNew = list.some((sess) => !prev.has(sess.ccSessionId))
    if (broughtNew) sessionsApi.watchGlobalActivity()
  },

  startMother: async (input) => {
    const res = await roomApi.startMother(input)
    useSessionFeatureStore.getState().note(res.sessionId, input.featureId)
    await get().refreshLiveSessions()
    return res
  },
}))

// A pane dormant passa a mostrar a sessão viva no lugar (mesmo paneId). Se outra
// pane já mostra essa sessão (a guarda do main re-anexou uma PTY que já tinha
// aba), a dormant sai e o foco vai para a existente: duas abas da mesma PTY não.
function adoptLiveSession(paneId: string, session: Session): void {
  const { panes } = useAppStore.getState()
  const existing = panes.find(
    (p) => p.paneId !== paneId && !p.dormant && p.session.id === session.id,
  )
  if (existing) {
    useAppStore.setState({
      panes: panes.filter((p) => p.paneId !== paneId),
      focusPaneId: existing.paneId,
    })
  } else {
    useAppStore.setState({
      panes: panes.map((p) => {
        if (p.paneId !== paneId || !p.dormant) return p
        const { dormant: _dormant, restoreError: _error, dormantReason: _reason, ...awake } = p
        return recoverInterruptedResume({
          ...awake,
          session,
          mode: session.codexNative ? 'chat' : awake.mode,
        })
      }),
    })
  }
  schedulePersist(useAppStore.getState().panes)
  void useAppStore.getState().refreshLiveSessions()
}

// "Tornar mãe" relança a conversa (kill + resume = sessions.id novo). O main avisa
// antes do kill: a pane vira dormant no lugar e o pty:exit (129) segue a regra da
// hibernação ('keep'), em vez de fechar a aba. A sessão relançada entra no mesmo
// paneId; se o relance falhar, a pane dormindo ainda acorda pelo clique.
export function holdPaneForRelaunch(sessionId: string, ccSessionId: string): void {
  const { panes } = useAppStore.getState()
  if (!panes.some((p) => !p.dormant && p.session.id === sessionId)) return
  hibernatedSessionIds.add(sessionId)
  useAppStore.setState({
    panes: panes.map((p) =>
      p.dormant || p.session.id !== sessionId
        ? p
        : {
            ...p,
            session: {
              ...p.session,
              id: `${DORMANT_ID_PREFIX}${ccSessionId}`,
              ccSessionId,
              status: 'exited',
              endedAt: null,
            },
            dormant: true,
          },
    ),
  })
  schedulePersist(useAppStore.getState().panes)
}

export function adoptRelaunchedSession(session: Session): void {
  const pane = useAppStore
    .getState()
    .panes.find((p) => p.dormant && p.session.ccSessionId === session.ccSessionId)
  if (pane) adoptLiveSession(pane.paneId, session)
}

const OOM_TOAST_MS = 12_000

// O kernel matou um processo da sessão por passar do teto de memória do scope.
export function onSessionOom(event: ScopeOomEvent): void {
  const { liveSessions, panes } = useAppStore.getState()
  const live = liveSessions.find((x) => x.id === event.sessionId)
  const pane = panes.find((p) => p.session.id === event.sessionId)
  const title = live ? liveSessionLabel(live) : (pane?.session.title ?? 'sem título')
  showToast({ title: oomToastText(title, event), durationMs: OOM_TOAST_MS })
  const cc = event.resumeCcSessionId
  if (!cc) return
  // O main manda este evento antes do pty:exit: a pane morta ainda está aqui e
  // sai já, senão o resumeSession a veria com o mesmo cc e não retomaria. Não é o
  // closePane: aquele é o "fechar aba" do usuário, com toast e Desfazer, e desfazer
  // aqui traria de volta a pane morta ao lado da retomada.
  if (pane) {
    useAppStore.setState((s) => ({ panes: s.panes.filter((p) => p.paneId !== pane.paneId) }))
    schedulePersist(useAppStore.getState().panes)
  }
  useAppStore
    .getState()
    .resumeSession(
      pane?.repo ?? live?.repo ?? null,
      pane?.projectName ?? live?.projectName ?? null,
      pane?.projectIcon ?? live?.projectIcon ?? null,
      pane?.projectColor ?? live?.projectColor ?? null,
      cc,
    )
    .catch((err) =>
      showToast({
        title: `sessão ${title} não foi retomada sozinha — retome`,
        body: ipcErrorMessage(err),
        durationMs: OOM_TOAST_MS,
      }),
    )
}

// O main retomou (handoffs:resume/adopt) a conversa de uma pane dormindo: a pane
// passa a mostrar essa sessão, sem um segundo resume.
function onDormantBecameLive({ ccSessionId, session }: DormantBecameLiveEvent): void {
  const pane = useAppStore
    .getState()
    .panes.find((p) => p.dormant && p.session.ccSessionId === ccSessionId)
  if (pane) adoptLiveSession(pane.paneId, session)
}

// A PTY saiu por hibernação (o evento vem ANTES do pty:exit): a pane vira dormant
// no lugar (mesmo paneId), como uma restaurada dormindo, e entra no dormantSync
// para o main conseguir acordá-la. O rascunho do Composer não migra: é 'pane:<paneId>'
// no app.db, e o paneId é o mesmo dormindo e acordada.
function onHibernated({ sessionId, ccSessionId, paneId, child }: SessionHibernatedEvent): void {
  hibernatedSessionIds.add(sessionId)
  if (child) {
    dropSleepingChildPane(sessionId)
    return
  }
  const { panes } = useAppStore.getState()
  if (!panes.some((p) => !p.dormant && p.session.id === sessionId)) {
    addHibernatedPane(sessionId, ccSessionId, paneId)
    return
  }
  useAppStore.setState({
    panes: panes.map((p) => {
      if (p.dormant || p.session.id !== sessionId) return p
      return {
        ...p,
        session: {
          ...p.session,
          id: `${DORMANT_ID_PREFIX}${ccSessionId}`,
          ccSessionId,
          status: 'exited',
          endedAt: null,
        },
        dormant: true,
        dormantReason: 'hibernated',
      }
    }),
  })
  schedulePersist(useAppStore.getState().panes)
}

// Filha de handoff concluído: dorme sem aba e segue vinculada (quem a acorda é o
// card dela ou a mãe). A pane, se houver, sai sem passar pelo closePane: aquele é
// o "fechar aba" do usuário, que avisa o main e cancelaria a hibernação.
function dropSleepingChildPane(sessionId: string): void {
  const { panes, liveSessions } = useAppStore.getState()
  const pane = panes.find((p) => !p.dormant && p.session.id === sessionId)
  const live = liveSessions.find((s) => s.id === sessionId)
  if (pane) {
    useAppStore.setState({ panes: panes.filter((p) => p.paneId !== pane.paneId) })
    schedulePersist(useAppStore.getState().panes)
  }
  showToast({
    title: 'Filha dormindo · segue vinculada',
    body: pane?.session.title ?? (live ? liveSessionLabel(live) : undefined),
  })
}

// A aba confirmada antes do /exit sumiu até o exit (fechada nessa janela): sem
// pane a conversa ficaria sem PTY e sem nada para acordá-la. Vira uma dormant
// 'hibernated' nova, com os dados da sessão viva que o store ainda conhece.
function addHibernatedPane(sessionId: string, ccSessionId: string, paneId: string | null): void {
  const { panes, liveSessions } = useAppStore.getState()
  if (panes.some((p) => p.session.ccSessionId === ccSessionId)) return
  const live = liveSessions.find((s) => s.id === sessionId)
  const id = paneId && !panes.some((p) => p.paneId === paneId) ? paneId : newPaneId()
  const base = dormantPaneFromSnapshot(
    {
      ccSessionId,
      repo: live?.repo ?? null,
      projectName: live?.projectName ?? null,
      projectIcon: live?.projectIcon ?? null,
      projectColor: live?.projectColor ?? null,
    },
    id,
  )
  const pane: ActivePane = {
    ...base,
    session: { ...base.session, title: live?.title ?? null },
    dormantReason: 'hibernated',
  }
  useAppStore.setState({ panes: [...panes, pane] })
  schedulePersist(useAppStore.getState().panes)
}

// O main confirma, logo antes do /exit, que uma aba acordada mostra esta PTY e
// que o usuário não está nela (aba focada, Composer com rascunho ou foco).
function answerPaneCheck({ requestId, sessionId }: PaneCheckRequest): void {
  const { panes, area } = useAppStore.getState()
  const pane = panes.find((p) => !p.dormant && p.session.id === sessionId)
  // Janela do mapa, coluna da mãe e Room mostram a PTY fora da aba: o usuário
  // está nela mesmo sem pane (filha em segundo plano) ou com a pane fora de foco.
  const hosted = useTerminalLease.getState().leases[sessionId] !== undefined
  if (!pane) {
    void sessionsApi.paneCheckResult({
      requestId,
      paneId: null,
      focused: hosted,
      composerHasText: false,
      composerFocused: false,
    })
    return
  }
  const activity = paneActivity(pane.paneId)
  void sessionsApi.paneCheckResult({
    requestId,
    paneId: pane.paneId,
    ...activity,
    // Fora da área de projetos a aba ativa do dockview não está à vista.
    focused: hosted || (activity.focused && area === 'projects'),
  })
}

// Wake pedido pelo main (wake da mãe, send-prompt): mesmo caminho do
// clique. Se a pane já acordou por outro caminho, devolve o id atual.
async function answerWakeRequest({ requestId, ccSessionId }: WakeRequest): Promise<void> {
  const find = () => useAppStore.getState().panes.find((p) => p.session.ccSessionId === ccSessionId)
  let pane = find()
  // O main pode pedir antes de o restore pôr as dormant no store (o sync do
  // processo anterior sobrevive ao reload): espera o restore antes de negar.
  if (!pane && !useAppStore.getState().restoreComplete) {
    await waitForRestore(WAKE_RESTORE_WAIT_MS)
    pane = find()
  }
  // Pref desligada: o main não deveria pedir (o registro dele fica vazio); se
  // pedir, nada acorda.
  if (useAppStore.getState().lazyRestore !== true) {
    void sessionsApi.wakeResult({ requestId, sessionId: null, error: 'lazy-restore-off' })
    return
  }
  if (!pane) {
    void sessionsApi.wakeResult({ requestId, sessionId: null, error: 'no-dormant-pane' })
    return
  }
  const sessionId = await useAppStore.getState().wakeDormantPane(pane.paneId)
  void sessionsApi.wakeResult(
    sessionId ? { requestId, sessionId } : { requestId, sessionId: null, error: 'resume-failed' },
  )
}

export const WAKE_RESTORE_WAIT_MS = 20_000

async function loadLazyRestore(): Promise<boolean> {
  const current = useAppStore.getState().lazyRestore
  if (current !== null) return current
  const on = await Promise.resolve()
    .then(() => prefsApi.get<unknown>(LAZY_RESTORE_PREF))
    .then((value) => value === true)
    .catch(() => false)
  useAppStore.setState({ lazyRestore: on })
  return on
}

function waitForRestore(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let off = () => {}
    const timer = setTimeout(() => {
      off()
      resolve()
    }, timeoutMs)
    off = useAppStore.subscribe((state) => {
      if (!state.restoreComplete) return
      clearTimeout(timer)
      off()
      resolve()
    })
  })
}

// O main espelha as panes dormindo (lista inteira) para conseguir acordá-las.
// Assinatura no store: pega toda mutação de panes sem cada action lembrar disso.
// Só com o live-watch ativo: é ele que escuta os wake-requests, sem ele o
// espelho não serve. null = nada enviado neste ciclo; depois de um reload o main
// ainda guarda a lista do processo anterior, então o primeiro sync sai sempre,
// vazio ou não.
let lastDormantKey: string | null = null
function dormantList(panes: ActivePane[]): DormantPaneInfo[] {
  return panes
    .filter((p) => p.dormant && p.session.ccSessionId)
    .map((p) => ({
      ccSessionId: p.session.ccSessionId as string,
      paneId: p.paneId,
      title: p.session.title,
      repoId: p.repo?.id ?? null,
    }))
}
function syncDormantPanes(panes: ActivePane[]): void {
  // Pref desligada: nada de espelho, como antes da feature.
  if (!liveWatchStarted || useAppStore.getState().lazyRestore !== true) return
  const list = dormantList(panes)
  const key = JSON.stringify(list)
  if (key === lastDormantKey) return
  lastDormantKey = key
  void sessionsApi
    .dormantSync(list)
    .then(applyDormantTitles)
    .catch(() => {
      // Sem o espelho o main só não acha a pane para acordar; o renderer segue igual.
      lastDormantKey = null
    })
}

// O snapshot não guarda o título: a pane dormindo nasce com title null e a aba
// caía no rótulo do repo ("Avulsa") a cada recriação do painel. O main devolve o
// título do DB; só preenche quem ainda está sem (resposta atrasada não sobrescreve
// nada). A chave do sync passa a ser a da lista já com o título — é o que o main
// guardou — então aplicar não dispara outro sync.
function applyDormantTitles(enriched: DormantPaneInfo[]): void {
  const byPane = new Map(enriched.map((info) => [info.paneId, info]))
  const panes = useAppStore.getState().panes
  let changed = false
  const next = panes.map((p) => {
    const info = byPane.get(p.paneId)
    if (!p.dormant || p.session.title !== null || !info?.title) return p
    if (info.ccSessionId !== p.session.ccSessionId) return p
    changed = true
    return { ...p, session: { ...p.session, title: info.title } }
  })
  if (!changed) return
  lastDormantKey = JSON.stringify(dormantList(next))
  useAppStore.setState({ panes: next })
}
useAppStore.subscribe((state, prev) => {
  // A pref chega depois do live-watch no boot: ligá-la manda o primeiro sync.
  if (state.panes !== prev.panes || state.lazyRestore !== prev.lazyRestore)
    syncDormantPanes(state.panes)
})
