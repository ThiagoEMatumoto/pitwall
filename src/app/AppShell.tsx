import 'dockview/dist/styles/dockview.css'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DockviewDefaultTab,
  DockviewReact,
  themeAbyss,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview'
import { FolderTree, Moon, PanelLeftOpen } from 'lucide-react'
import { Sidebar } from './Sidebar'
import { startAreaHistory } from './area-history'
import { handleDockKeys } from './dock-keys'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { activePaneIdOf } from './active-pane'
import { Icon } from '@/components/ui/Icon'
import { TitleBar, type ProjectFocus } from '@/features/titlebar/TitleBar'
import { PistaDock, togglePista } from '@/features/pista'
import { ProjectsSidebar } from '@/features/projects/ProjectsSidebar'
import {
  ArchitectureArea,
  CcConfigsArea,
  DesignArea,
  DiagramsArea,
  FeatureRoom,
  FeaturesArea,
  HandoffsPanel,
  MetricsArea,
  ObjectivesArea,
  OverviewArea,
  SessionMap,
  TasksArea,
  usePrefetchLazyAreas,
} from './lazy-areas'
import { Terminal } from '@/features/sessions/Terminal'
import { DormantPane } from '@/features/sessions/DormantPane'
import { createActivationWaker } from '@/features/sessions/dormant-wake'
import { noteActivePane } from '@/features/sessions/pane-activity'
import { SessionFeatureChip } from '@/features/sessions/SessionFeatureChip'
import { SettingsDialog } from '@/features/settings/SettingsDialog'
import { CommandPalette } from '@/features/command-palette/CommandPalette'
import { SessionSwitcher } from '@/features/session-switcher/SessionSwitcher'
import { FeatureSwitcher } from '@/features/session-canvas/FeatureSwitcher'
import { QuickComposer } from '@/features/quick-composer/QuickComposer'
import { useQuickComposerStore } from '@/features/quick-composer/quick-composer-store'
import { NewSessionFlow } from '@/features/sessions/NewSessionFlow'
import {
  UpdateToast,
  useUpdateStatusFeed,
  useUpdateToastShown,
} from '@/features/updates/UpdateToast'
import { NotificationToast } from '@/features/notifications/NotificationToast'
import { useMaybeUndeliveredToasts } from '@/features/quick-composer/maybe-undelivered-toasts'
import {
  useAppStore,
  setDefaultPaneModeFallback,
  type ActivePane,
  type Area,
} from '@/store/appStore'
import { useSessionPrefsStore } from '@/lib/session-prefs-store'
import { batonApi, projectsApi, sessionsApi, workspaceApi } from '@/lib/ipc'
import { showToast } from '@/features/notifications/toast-store'
import { childrenMissedToast } from '@/features/handoffs/crew'
import { listenChildActivity } from '@/features/handoffs/child-activity-store'
import { closeChildTab, useIsLinkedChild } from '@/features/handoffs/end-child'
import { layoutRestoreStep } from '../../shared/dock-layout-restore'
import { formatCombo, matchCombo, resolveCombo, type Combo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import { useTerminalPrefsStore } from '@/lib/terminal-prefs-store'
import { useFilesStore } from '@/lib/files-store'
import { FilesPanel } from '@/features/files/FilesPanel'
import { HandoffApprovalDialog } from '@/features/handoffs/HandoffApprovalDialog'
import {
  CrewDock,
  MAP_DOCK_HOST_ID,
  useCrewDockWidth,
  useHasCrew,
} from '@/features/handoffs/CrewDock'
import { CrewPeek } from '@/features/handoffs/CrewPeek'
import { ProjectsViewToggle } from '@/features/session-canvas/ProjectsViewToggle'
import { useProjectsViewStore } from '@/features/session-canvas/projects-view-store'
import { useMotherDockStore } from '@/features/session-canvas/mother-dock'
import { focusActiveTerminal } from '@/features/session-canvas/focus-active-terminal'
import { useLeaveMapOnSessionFocus } from '@/features/session-canvas/useLeaveMapOnSessionFocus'
import { useCrewDockStore } from '@/features/handoffs/crew-dock-store'
import { useElementHeight, useToastPlacement } from './useToastPlacement'
import { useCrewDockAutoCollapse } from './useCrewDockAutoCollapse'
import { useAttentionListStore } from '@/store/attentionStore'
import { useHandoffs } from '@/features/handoffs/useHandoffs'
import { AttentionHud } from '@/features/session-switcher/AttentionHud'
import {
  attentionKeyAction,
  attentionKeysBlocked,
} from '@/features/session-switcher/attention-keys'
import {
  cycleAttention,
  getAttentionQueue,
  goBackSession,
  useAttentionStore,
} from '@/features/session-switcher/useAttentionQueue'
import { useSessionMruStore } from '@/store/session-mru-store'
import { listenSessionFeatureChanges } from '@/store/sessionFeatureStore'
import { liveKeyOf } from '@/features/sessions/live-key'
import { SessionLinkHud } from '@/features/sessions/SessionLinkHud'
import { ProviderBadge } from '@/features/sessions/ProviderBadge'
import { sessionLinkKeyAction, stepSessionLink } from '@/features/sessions/session-link-nav'
import { flushAllDrafts } from '@/features/sessions/composer-draft-persister'

interface PaneParams {
  pane: ActivePane
}

// O dockview renderiza este painel fora da árvore do AppShell, então em vez de
// prop drilling usamos um CustomEvent pra pedir a abertura das Configurações.
function requestOpenSettings() {
  window.dispatchEvent(new CustomEvent('cm:open-settings'))
}

// Rótulo atual da aba (o Terminal o atualiza via setTitle; o fromJSON traz o salvo).
function usePanelTitle(api: IDockviewPanelProps['api']): string | undefined {
  const [title, setTitle] = useState(api.title)
  useEffect(() => {
    setTitle(api.title)
    const sub = api.onDidTitleChange((e) => setTitle(e.title))
    return () => sub.dispose()
  }, [api])
  return title
}

function TerminalPanel(props: IDockviewPanelProps<PaneParams>) {
  const closePane = useAppStore((s) => s.closePane)
  const openSession = useAppStore((s) => s.openSession)
  const endSession = useAppStore((s) => s.endSession)
  const setPaneMode = useAppStore((s) => s.setPaneMode)
  const wakeDormantPane = useAppStore((s) => s.wakeDormantPane)
  const tabTitle = usePanelTitle(props.api)
  // Busca a pane no store pelo id do painel (= paneId). Após api.fromJSON do
  // restore, os params serializados no JSON podem estar stale (session/repo são
  // recriados pelo resume), então a fonte da verdade é sempre o store. Fallback
  // para os params se ainda não estiver no store (transição de addPanel).
  const fromStore = useAppStore((s) => s.panes.find((p) => p.paneId === props.api.id))
  const pane = fromStore ?? props.params.pane
  const dormantTitle = pane?.dormant ? pane.session.title : null
  // O título do sync chega depois de o painel existir: leva para a aba.
  useEffect(() => {
    if (dormantTitle && props.api.title !== dormantTitle) props.api.setTitle(dormantTitle)
  }, [dormantTitle, props.api])
  // Painel órfão: existe no dockview mas a pane sumiu do store (resume falhou ou
  // foi fechada). Nada a renderizar — o effect de restore/reconcile vai removê-lo.
  if (!pane) return null
  if (pane.dormant)
    return (
      <DormantPane
        pane={pane}
        tabTitle={tabTitle}
        onWake={() => void wakeDormantPane(pane.paneId)}
      />
    )
  return (
    <Terminal
      session={pane.session}
      paneId={pane.paneId}
      panelVisibility={props.api}
      repoLabel={pane.repo?.label ?? 'Avulsa'}
      repoPath={pane.repo?.path ?? ''}
      projectName={pane.projectName ?? ''}
      projectIcon={pane.projectIcon}
      projectColor={pane.projectColor}
      mode={pane.mode}
      background={pane.background}
      onToggleMode={() => setPaneMode(pane.paneId, pane.mode === 'chat' ? 'terminal' : 'chat')}
      onClose={() => closePane(pane.paneId)}
      onTitleChange={(t) => props.api.setTitle(t)}
      onReopen={() => {
        // closePane não mata mais; kill explícito evita vazar a PTY antiga.
        // immediate: a sessão já está exited — passar pelo fluxo de undo
        // mostraria um toast espúrio cujo "Desfazer" restauraria a pane morta
        // ao lado da recém-reaberta.
        endSession(pane.session.id, { immediate: true })
        void openSession(pane.repo, pane.projectName, pane.projectIcon, pane.projectColor)
      }}
      onOpenSettings={requestOpenSettings}
    />
  )
}

// Aba do dockview com um dot na cor do projeto e o badge do provider antes do
// título/close padrão.
// Reusa DockviewDefaultTab pra herdar o título dinâmico (api.title via setTitle) e o X.
function TerminalTab(props: IDockviewPanelHeaderProps<PaneParams>) {
  // Mesma regra do TerminalPanel: a pane vem do STORE pelo id do painel
  // (= paneId). Os params serializados podem estar stale depois do fromJSON — e
  // ali a sessão é OUTRA (recriada pelo resume), então o id de params levaria a
  // marca da feature errada (ou a nenhuma).
  const pane = useAppStore((s) => s.panes.find((p) => p.paneId === props.api.id))
  const color = (pane ?? props.params.pane)?.projectColor ?? null
  // O X (e o clique do meio) da aba de uma FILHA encerra o processo; o das outras
  // só tira a aba da tela. Ctrl+W e fechar o grupo seguem minimizando sempre.
  const isChild = useIsLinkedChild(pane?.session.id)
  const paneId = props.api.id
  return (
    <div className="flex items-center">
      <span
        className="ml-g2 mr-g1 size-g2 shrink-0 rounded-full"
        style={{ background: color ?? 'var(--color-border)' }}
      />
      {/* Antes do título: depois dele o badge ficava do lado de fora do X. */}
      <ProviderBadge provider={pane?.session.provider} className="mr-g0h" />
      <DockviewDefaultTab
        {...props}
        title={
          isChild
            ? 'Fechar (X) encerra a filha: mata o processo; ela segue vinculada à mãe e retomável. Para só tirar da tela, use Minimizar'
            : 'Fechar (X) só tira a aba da tela; não encerra a sessão'
        }
        closeActionOverride={isChild ? () => closeChildTab(paneId) : undefined}
      />
      {pane?.dormant && !pane.restoreError && (
        <span
          role="img"
          title={pane.dormantReason === 'hibernated' ? 'Hibernada' : 'Dormindo'}
          aria-label={pane.dormantReason === 'hibernated' ? 'Hibernada' : 'Dormindo'}
          className="mr-g1 flex"
        >
          <Icon as={Moon} size={11} className="text-[var(--color-text-dim)]" />
        </span>
      )}
      <SessionFeatureChip
        sessionId={pane?.session.id}
        ccSessionId={pane?.dormant ? pane.session.ccSessionId : null}
        density="dot"
        className="mr-g1"
      />
    </div>
  )
}

// Quais painéis o dockview tem, sem a ordem nem o arranjo.
function panelSetKey(api: DockviewApi): string {
  return api.panels
    .map((p) => p.id)
    .sort()
    .join('|')
}

// Título inicial legível pra aba (nunca o paneId). O Terminal sobrescreve ao vivo
// via onTitleChange assim que o nome do CC chega.
// Dormindo não tem Terminal para mandar o nome: o título é o do store (DB via sync).
function paneTabTitle(pane: ActivePane): string {
  if (pane.dormant && pane.session.title) return pane.session.title
  const repoLabel = pane.repo?.label ?? 'Avulsa'
  if (!pane.projectName) return repoLabel
  return `${pane.projectIcon ?? ''} ${repoLabel}`.trim()
}

const components = { terminal: TerminalPanel }
const tabComponents = { terminal: TerminalTab }

export function AppShell() {
  useMaybeUndeliveredToasts()
  usePrefetchLazyAreas()
  const area = useAppStore((s) => s.area)
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const panes = useAppStore((s) => s.panes)
  const closePane = useAppStore((s) => s.closePane)
  const openSession = useAppStore((s) => s.openSession)
  const restoreBlocked = useAppStore((s) => s.restoreBlocked)
  const retryRestore = useAppStore((s) => s.retryRestore)
  const pendingLayout = useAppStore((s) => s.pendingLayout)
  const restoreComplete = useAppStore((s) => s.restoreComplete)
  const clearPendingLayout = useAppStore((s) => s.clearPendingLayout)
  const focusPaneId = useAppStore((s) => s.focusPaneId)
  const clearFocusPane = useAppStore((s) => s.clearFocusPane)
  const gridRequest = useAppStore((s) => s.gridRequest)
  const clearGridRequest = useAppStore((s) => s.clearGridRequest)
  const startLiveWatch = useAppStore((s) => s.startLiveWatch)
  const stopLiveWatch = useAppStore((s) => s.stopLiveWatch)
  const activeProjectId = useAppStore((s) => s.activeProjectId)
  const filesOpen = useFilesStore((s) => s.open)
  const toggleFiles = useFilesStore((s) => s.toggle)
  const setFileRoots = useFilesStore((s) => s.setRoots)
  const fileRoots = useFilesStore((s) => s.roots)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [newSessionOpen, setNewSessionOpen] = useState(false)
  const overrides = useKeybindingsStore((s) => s.overrides)
  const projectsView = useProjectsViewStore((s) => s.view)
  useLeaveMapOnSessionFocus()
  const loadKeybindings = useKeybindingsStore((s) => s.load)
  // A pilha de toasts encosta na direita — onde o Crew Dock vive. Recua pela
  // largura dele pra não cobrir os cards das filhas (e o input de resposta).
  const crewDockWidth = useCrewDockWidth()
  const hasCrew = useHasCrew()
  // O Pista ocupa o rodapé em todas as áreas: a pilha sobe para cima dele.
  const [pistaSlot, setPistaSlot] = useState<HTMLDivElement | null>(null)
  const pistaHeight = useElementHeight(pistaSlot)
  // Linha de conteúdo (área + Equipe): estreita demais, a Equipe recolhe sozinha.
  const [contentRow, setContentRow] = useState<HTMLDivElement | null>(null)
  useCrewDockAutoCollapse(contentRow)
  // Com o peek aberto a pilha sai de cima do input de resposta (ver toast-placement).
  const toastPlacement = useToastPlacement(crewDockWidth, pistaHeight)
  useUpdateStatusFeed()
  const updateShown = useUpdateToastShown()
  const toastStyle = {
    right: toastPlacement.right,
    top: toastPlacement.top,
    bottom: toastPlacement.bottom,
    zIndex: toastPlacement.zIndex,
    maxWidth: toastPlacement.maxWidth,
  }

  // Handoffs cross-repo: assina pendentes + aplica auto-approve (gate humano via
  // <HandoffApprovalDialog/> quando o auto-approve está desligado).
  useHandoffs()
  // Fila única de atenção (attention:list + attention:changed): HUD, dock e Ctrl+`.
  useEffect(() => {
    void useAttentionListStore.getState().load()
  }, [])

  const apiRef = useRef<DockviewApi | null>(null)
  const [ready, setReady] = useState(false)
  // Pane ativo do dockview (espelho em state pra efeitos reagirem à troca).
  const [activePanelId, setActivePanelId] = useState<string | null>(null)
  // paneIds que o store já removeu — usado pra suprimir o eco do onDidRemovePanel
  // (quando nós mesmos chamamos api.removePanel, ele dispara o evento de volta).
  const removingFromStore = useRef(new Set<string>())
  // Posição do próximo painel novo. O atalho seta a intent ANTES de openSession;
  // o reconcile consome no addPanel (relativo ao painel ativo) e reseta pra default.
  // 'tab' = mesmo grupo do ativo; 'right'/'below' = split. undefined = clique normal
  // no repo, mantendo o comportamento atual (split à direita do ativo).
  const nextPosition = useRef<'tab' | 'right' | 'below' | undefined>(undefined)
  // Guard: true enquanto api.fromJSON do restore roda — suprime persist e a
  // reconciliação store→dockview (que duplicaria/removeria painéis).
  const applyingLayout = useRef(false)
  // true enquanto a reconciliação adiciona/remove painéis: o addPanel ativa o
  // painel novo, e isso não é o usuário escolhendo acordar uma aba dormindo.
  const reconciling = useRef(false)
  // Wake por ativação só depois do dwell, e nunca pela reativação que o dockview
  // faz ao remover/mover um painel (X, arrastar entre grupos).
  const activationWaker = useRef(
    createActivationWaker((paneId) => apiRef.current?.activePanel?.id === paneId),
  )
  useEffect(() => {
    const waker = activationWaker.current
    return () => waker.dispose()
  }, [])
  // false até o fluxo de restore concluir (ou se não houver restore pendente).
  // Enquanto false, NÃO persistimos layout (evita sobrescrever o salvo com vazio
  // antes das panes voltarem).
  const restoreDone = useRef(false)
  // Timer de fallback: aplica o layout parcial se algum resume não voltar a tempo.
  const fallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Debounce do persist de layout: onDidLayoutChange dispara a cada drag/resize.
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Conjunto de painéis do último layout gravado. Mudou (aba aberta/fechada) =
  // grava já, junto do open_panes que o store gravou no mesmo tick; drag/resize
  // segue no debounce.
  const savedLayoutPanels = useRef<string | null>(null)

  const saveLayoutNow = useCallback(() => {
    if (layoutTimer.current) clearTimeout(layoutTimer.current)
    layoutTimer.current = null
    const api = apiRef.current
    if (!api) return
    savedLayoutPanels.current = panelSetKey(api)
    const layout = api.panels.length > 0 ? JSON.stringify(api.toJSON()) : null
    void workspaceApi.saveLayout(layout)
  }, [])

  // Quit/reload com um drag ainda no debounce: grava antes de a janela sumir.
  useEffect(() => {
    const flush = () => {
      if (layoutTimer.current) saveLayoutNow()
    }
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [saveLayoutNow])

  // Alinha o seletor do painel de arquivos ao repo do pane ATIVO do dockview.
  // Preserva a escolha manual enquanto o pane ativo não muda (só re-seleciona
  // quando o repo do ativo difere do selecionado).
  const syncFilesRepoToActivePane = useCallback(() => {
    const id = apiRef.current?.activePanel?.id
    if (!id) return
    const pane = useAppStore.getState().panes.find((p) => p.paneId === id)
    const repoPath = pane?.repo?.path
    if (!repoPath) return
    const fs = useFilesStore.getState()
    if (fs.selectedRoot === repoPath) return
    if (fs.roots.some((r) => r.path === repoPath)) fs.selectRoot(repoPath)
  }, [])

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api
      // Default contextual: ao trocar o pane ativo, o seletor de arquivos segue
      // o repo daquele terminal (quando está entre os roots).
      event.api.onDidActivePanelChange(() => {
        // Troca de pane: o rascunho da que perdeu o foco vai para o disco já,
        // sem IPC síncrono (o renderer não espera o main para trocar).
        void flushAllDrafts()
        syncFilesRepoToActivePane()
        const id = activePaneIdOf(event.api)
        setActivePanelId(id)
        noteActivePane(id)
        const userChoice = !applyingLayout.current && !reconciling.current
        activationWaker.current.activated(userChoice ? id : null)
      })
      event.api.onDidMovePanel(() => activationWaker.current.panelRemovedOrMoved())
      event.api.onDidRemovePanel((panel) => {
        activationWaker.current.panelRemovedOrMoved()
        // Loop guard: se a remoção partiu do store (api.removePanel nosso), ignora.
        if (removingFromStore.current.delete(panel.id)) return
        // Veio do usuário (botão X do dockview / move). closePane é idempotente.
        if (useAppStore.getState().panes.some((p) => p.paneId === panel.id)) {
          closePane(panel.id)
        }
      })
      event.api.onDidLayoutChange(() => {
        // Não persiste enquanto aplicamos o layout do restore (evita salvar estados
        // intermediários da reconstrução) nem antes do restore ter terminado.
        if (applyingLayout.current || !restoreDone.current) return
        if (panelSetKey(event.api) !== savedLayoutPanels.current) {
          saveLayoutNow()
          return
        }
        if (layoutTimer.current) clearTimeout(layoutTimer.current)
        layoutTimer.current = setTimeout(saveLayoutNow, 500)
      })
      setReady(true)
    },
    [closePane, syncFilesRepoToActivePane, saveLayoutNow],
  )

  // Bastão da mãe: filha que não recebeu a nota do endereço novo segue escrevendo
  // para a antecessora. O diálogo já fechou quando a nota termina, então o aviso
  // mora aqui, assinado uma vez pela vida do app.
  useEffect(
    () => batonApi.onChildrenMissed((payload) => showToast(childrenMissedToast(payload))),
    [],
  )

  useEffect(() => listenSessionFeatureChanges(), [])

  useEffect(() => startAreaHistory(), [])

  // Mensagem da mãe para filha sem aba: marca não lida e avisa, sem roubar o foco.
  useEffect(() => listenChildActivity(), [])

  // Restore do layout exato. Quando há pendingLayout, aplicamos api.fromJSON UMA
  // vez — em vez de deixar o effect de reconciliação criar os painéis no arranjo
  // padrão. Esperamos as panes do restore (criadas com os paneIds salvos) já
  // existirem no store antes de aplicar, pra que os ids do layout batam.
  useEffect(() => {
    if (!ready) return
    const api = apiRef.current
    if (!api) return

    // Sem layout pendente: nada a restaurar, libera o persist normal.
    if (!pendingLayout) {
      restoreDone.current = true
      return
    }

    let layout: ReturnType<DockviewApi['toJSON']>
    let wantedIds: string[]
    try {
      layout = JSON.parse(pendingLayout)
      wantedIds = Object.keys(layout?.panels ?? {})
    } catch {
      // Layout corrompido: descarta e cai no fluxo padrão (addPanel).
      clearPendingLayout()
      restoreDone.current = true
      return
    }

    // Ainda faltam panes do layout voltando do resume: espera o próximo render.
    // O fallback aplica o parcial (remove órfãos) se algum resume falhar, ou
    // desiste do layout se o restore terminou sem nenhuma delas.
    const step = layoutRestoreStep(wantedIds, new Set(panes.map((p) => p.paneId)), restoreComplete)
    if (step === 'wait') return

    const apply = () => {
      if (!pendingLayout) return
      applyingLayout.current = true
      try {
        // O fallback dispara depois: confere as panes de agora, não as do render
        // que o armou. Órfãs saem do JSON pra fromJSON não materializá-las.
        const back = new Set(useAppStore.getState().panes.map((p) => p.paneId))
        const orphans = wantedIds.filter((id) => !back.has(id))
        for (const id of orphans) delete layout.panels[id]
        // Nenhuma voltou: o layout não serve; a reconciliação monta o grid padrão.
        if (orphans.length === wantedIds.length) return
        api.fromJSON(layout)
        // Sincroniza params de cada painel com a pane do store (id = paneId).
        for (const panel of api.panels) {
          const pane = useAppStore.getState().panes.find((p) => p.paneId === panel.id)
          if (pane) panel.api.updateParameters({ pane })
        }
      } catch {
        // fromJSON falhou: limpa tudo e deixa o effect de reconciliação refazer
        // os painéis no arranjo padrão (addPanel).
        for (const panel of api.panels) {
          removingFromStore.current.add(panel.id)
          api.removePanel(panel)
        }
      } finally {
        applyingLayout.current = false
        clearPendingLayout()
        restoreDone.current = true
        if (fallbackTimer.current) {
          clearTimeout(fallbackTimer.current)
          fallbackTimer.current = null
        }
      }
    }

    if (step === 'apply') {
      apply()
    } else if (!fallbackTimer.current) {
      // Algumas panes ainda não voltaram; dá um tempo extra antes de aplicar o
      // parcial. Se chegarem antes, o ramo allBack acima dispara e limpa o timer.
      fallbackTimer.current = setTimeout(apply, 1500)
    }
  }, [ready, panes, pendingLayout, clearPendingLayout, restoreComplete])

  // Reconciliação store → dockview. O store é a fonte da verdade: criamos painéis
  // pra panes novas e removemos painéis órfãos, SEM tocar nos painéis existentes
  // (preserva o xterm vivo). defaultRenderer="always" mantém o DOM montado em
  // move/split, então arrastar uma pane não remonta o Terminal.
  useEffect(() => {
    const api = apiRef.current
    if (!api) return
    // Durante o restore (pendingLayout setado) ou enquanto api.fromJSON roda, o
    // effect de restore é o dono dos painéis. Não reconciliamos aqui pra não criar
    // painéis no arranjo padrão (antes do fromJSON) nem remover panes que ainda
    // estão voltando do resume. Após o fromJSON, pendingLayout é limpo e este
    // effect roda de novo — aí os painéis já existem com os ids certos e ele só
    // atualiza params (não duplica).
    // gridRequest pendente: o effect de grade é o dono dos painéis (recria em
    // grade). Não reconciliamos aqui pra não criar no arranjo padrão antes.
    if (pendingLayout || gridRequest || applyingLayout.current) return

    const storeIds = new Set(panes.map((p) => p.paneId))
    reconciling.current = true
    try {
      for (const panel of api.panels) {
        if (!storeIds.has(panel.id)) {
          removingFromStore.current.add(panel.id)
          api.removePanel(panel)
        }
      }

      for (const pane of panes) {
        const existing = api.getPanel(pane.paneId)
        if (existing) {
          // Atualiza os params caso o objeto pane tenha sido recriado (ex: rename).
          existing.api.updateParameters({ pane })
          continue
        }
        const active = api.activePanel
        // Nascida em segundo plano: aba INATIVA no grupo do ativo, sem gastar a
        // intent do atalho. Ativa, o xterm dela tomaria o teclado.
        if (pane.background && active) {
          api.addPanel<PaneParams>({
            id: pane.paneId,
            component: 'terminal',
            tabComponent: 'terminal',
            title: paneTabTitle(pane),
            params: { pane },
            position: { referencePanel: active.id, direction: 'within' },
            inactive: true,
          })
          continue
        }
        const intent = nextPosition.current
        // Sem ativo: primeiro painel, sem posição relativa. Com ativo: 'tab' entra no
        // mesmo grupo (within); 'right'/'below' fazem split; default (clique) = right.
        const position = active
          ? intent === 'tab'
            ? { referenceGroup: active.group.id }
            : { referencePanel: active.id, direction: intent ?? 'right' }
          : undefined
        api.addPanel<PaneParams>({
          id: pane.paneId,
          component: 'terminal',
          tabComponent: 'terminal',
          title: paneTabTitle(pane),
          params: { pane },
          position,
        })
        nextPosition.current = undefined
      }
    } finally {
      reconciling.current = false
    }
  }, [panes, ready, pendingLayout, gridRequest])

  // Saiu do mapa (toggle, atalho ou aba aberta de dentro dele): o foco volta pro
  // xterm do painel ativo. Dois frames: o overlay do mapa desmonta e, quando a
  // saída foi por abrir uma aba, o dockview ativa o painel novo antes.
  const prevProjectsView = useRef(projectsView)
  useEffect(() => {
    const leftMap = prevProjectsView.current === 'map' && projectsView === 'terminals'
    prevProjectsView.current = projectsView
    if (!leftMap || area !== 'projects') return
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        focusActiveTerminal(apiRef.current?.activePanel?.view.content.element)
      })
    })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
    }
  }, [projectsView, area])

  // Foca um painel existente quando a lista de sessões pede (clique simples). Roda
  // após a reconciliação garantir que o painel existe.
  useEffect(() => {
    if (!focusPaneId) return
    const api = apiRef.current
    if (!api) return
    const panel = api.getPanel(focusPaneId)
    if (panel) {
      panel.api.setActive()
      panel.focus()
      clearFocusPane()
    }
  }, [focusPaneId, panes, ready, clearFocusPane])

  // Monta a grade imperativa pedida pela multi-seleção ("abrir N em grade"). Espera
  // todas as panes selecionadas existirem no store; respeita applyingLayout (não
  // briga com o fromJSON do restore). Remove os painéis fora da seleção e recria os
  // selecionados em linhas×colunas balanceadas (cols = ceil(sqrt(N))).
  useEffect(() => {
    if (!gridRequest || gridRequest.length === 0) return
    if (applyingLayout.current) return
    const api = apiRef.current
    if (!api) return
    const storeIds = new Set(panes.map((p) => p.paneId))
    if (!gridRequest.every((id) => storeIds.has(id))) return

    const ids = gridRequest
    const cols = Math.ceil(Math.sqrt(ids.length))
    applyingLayout.current = true
    try {
      // Limpa todos os painéis atuais; recria só os selecionados em grade.
      for (const panel of api.panels) {
        removingFromStore.current.add(panel.id)
        api.removePanel(panel)
      }
      // Mapa linha→primeiro paneId da linha (referência para o split vertical).
      const rowAnchors: string[] = []
      ids.forEach((id, i) => {
        const col = i % cols
        const row = Math.floor(i / cols)
        const pane = panes.find((p) => p.paneId === id)
        if (!pane) return
        let position: Parameters<DockviewApi['addPanel']>[0]['position']
        if (i === 0) {
          position = undefined
        } else if (col === 0) {
          // Início de uma nova linha: split abaixo da âncora da linha anterior.
          position = { referencePanel: rowAnchors[row - 1], direction: 'below' }
        } else {
          // Próxima coluna na mesma linha: split à direita da anterior.
          position = { referencePanel: ids[i - 1], direction: 'right' }
        }
        if (col === 0) rowAnchors[row] = id
        api.addPanel<PaneParams>({
          id,
          component: 'terminal',
          tabComponent: 'terminal',
          title: paneTabTitle(pane),
          params: { pane },
          position,
        })
      })
      // O que ficou no store fora da seleção (abas dormindo): aba INATIVA no grupo
      // da última célula. Ativa, ela acordaria a pane (onDidActivePanelChange).
      const lastId = ids[ids.length - 1]
      for (const pane of panes) {
        if (ids.includes(pane.paneId) || !api.getPanel(lastId)) continue
        api.addPanel<PaneParams>({
          id: pane.paneId,
          component: 'terminal',
          tabComponent: 'terminal',
          title: paneTabTitle(pane),
          params: { pane },
          position: { referencePanel: lastId, direction: 'within' },
          inactive: true,
        })
      }
    } finally {
      applyingLayout.current = false
      clearGridRequest()
      restoreDone.current = true
    }
  }, [gridRequest, panes, ready, clearGridRequest])

  // Command palette: Ctrl+K (Cmd+K no mac). preventDefault antes do xterm processar
  // — o attachCustomKeyEventHandler do Terminal só intercepta copy/paste e devolve
  // o resto, então este listener global (capture) ganha a tecla antes do claude.
  // O 'k' nunca é um combo crítico do claude, então o app pode ter prioridade aqui.
  // Carrega os overrides de keybinding persistidos uma vez no boot.
  useEffect(() => {
    void loadKeybindings()
    void useTerminalPrefsStore.getState().load()
    // Carga única das prefs de sessão. O modo padrão do painel precisa estar no
    // cache síncrono do appStore antes do primeiro spawn/restore de pane.
    void useSessionPrefsStore
      .getState()
      .load()
      .then(() => setDefaultPaneModeFallback(useSessionPrefsStore.getState().defaultPaneMode))
  }, [loadKeybindings])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Fila de atenção (Alt+A / Alt+Shift+A / Alt+Q). stopPropagation além do
      // preventDefault: sem ele o xterm ainda recebe o keydown e manda ESC+a pro PTY.
      // Autorepeat é engolido sem andar: segurar a tecla não dispara uma rajada de pulos.
      const attention = attentionKeyAction(e, overrides, useAppStore.getState().area)
      if (attention && !attentionKeysBlocked()) {
        e.preventDefault()
        e.stopPropagation()
        if (e.repeat) return
        if (attention === 'back') goBackSession()
        else cycleAttention(getAttentionQueue(), attention === 'next' ? 1 : -1)
        return
      }
      // Alt+,/Alt+.: anda pelas relações da sessão (mãe → irmãs → filhas; bastão ao
      // lado). Mesmo contrato do Alt+A: engole antes do xterm e cede a overlays; em
      // campo de texto do app a tecla fica pro campo (sessionLinkKeyAction).
      const linkStep = sessionLinkKeyAction(e, overrides, useAppStore.getState().area)
      // Com o lift do mapa aberto, Alt+,/Alt+. trocam de sessão na faixa da modal
      // (CrewPeek, listener próprio) em vez de navegar até a aba. A tecla é
      // engolida aqui mesmo assim: com menos de 2 sessões na faixa ninguém a
      // trata, e o xterm da modal mandaria ESC+'.' à TUI (lido como Esc).
      const liftOpen = document.querySelector('[data-peek-lift]') !== null
      if (linkStep && liftOpen) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      if (linkStep && !attentionKeysBlocked()) {
        e.preventDefault()
        e.stopPropagation()
        if (e.repeat) return
        stepSessionLink(linkStep === 'next' ? 1 : -1)
        return
      }
      // Todos os atalhos abaixo também param a propagação: só preventDefault não
      // impede o xterm de receber o keydown (Ctrl+K chegava como \x0b e apagava o
      // rascunho do claude).
      if (matchCombo(e, resolveCombo('palette.toggle', overrides))) {
        e.preventDefault()
        e.stopPropagation()
        setPaletteOpen((v) => !v)
        return
      }
      // Ctrl+Shift+Enter: compositor flutuante (manda pra qualquer sessão viva).
      // stopPropagation: no composer da aba, Ctrl+Enter enviaria o rascunho.
      if (matchCombo(e, resolveCombo('quickComposer.open', overrides))) {
        e.preventDefault()
        e.stopPropagation()
        const qc = useQuickComposerStore.getState()
        if (qc.open) qc.close()
        else qc.openFor(null)
        return
      }
      // Ctrl+Shift+A: abre o seletor de sessões (overlay). Não troca de área —
      // o split/xterm continuam montados por trás.
      if (matchCombo(e, resolveCombo('switcher.open', overrides))) {
        e.preventDefault()
        e.stopPropagation()
        setSwitcherOpen(true)
        return
      }
      // Ctrl+N: fluxo global de nova sessão (escolher repo → diálogo de spawn).
      // Funciona sem pane ativo; capture ganha a tecla antes do xterm/Electron
      // (menu de aplicação é null, então não há accelerator competindo).
      if (matchCombo(e, resolveCombo('session.new', overrides))) {
        e.preventDefault()
        e.stopPropagation()
        setNewSessionOpen(true)
        return
      }
      // Ctrl+J mostra/esconde o Pista; Ctrl+Shift+J leva o foco pro Crew Dock
      // (expandindo se estiver colapsado), a porta de entrada do quick look: com o
      // foco DENTRO do dock, ↑/↓ navegam os cards e Espaço abre o peek. Os dois só
      // fora do terminal: com o foco no xterm a tecla é do PTY (^J).
      const dockActions = {
        togglePista: () =>
          togglePista(useAppStore.getState().area === 'projects' ? 'projects' : 'other'),
        focusCrew: hasCrew ? () => useCrewDockStore.getState().requestFocus() : undefined,
      }
      if (handleDockKeys(e, overrides, dockActions)) return
      // Ctrl+Shift+O fora do mapa: sem isto o xterm recebia ^O (Ctrl+O do claude
      // alterna o transcript). Abre o mapa e deixa o pedido para ele resolver a mãe
      // da aba em foco; com o mapa na tela, quem atende é o SessionMap.
      if (matchCombo(e, resolveCombo('mother.focus', overrides))) {
        const onMap =
          useAppStore.getState().area === 'projects' &&
          useProjectsViewStore.getState().view === 'map'
        if (onMap) return
        e.preventDefault()
        e.stopPropagation()
        if (e.repeat) return
        const activeId = apiRef.current?.activePanel?.id
        const pane = useAppStore.getState().panes.find((p) => p.paneId === activeId)
        // Pane dormindo não tem sessão viva no mapa: o id sintético não casa com nó nenhum.
        useMotherDockStore
          .getState()
          .requestFromOutside(pane && !pane.dormant ? pane.session.id : null)
        useAppStore.getState().setArea('projects')
        useProjectsViewStore.getState().setView('map')
        return
      }
      // Ctrl+Shift+P fora do mapa: idem (o xterm recebia ^P). Lá o painel não está
      // na tela, então o atalho leva ao mapa com ele aberto; no mapa, o MotherDock
      // alterna.
      if (matchCombo(e, resolveCombo('mother.togglePanel', overrides))) {
        const onMap =
          useAppStore.getState().area === 'projects' &&
          useProjectsViewStore.getState().view === 'map'
        if (onMap) return
        e.preventDefault()
        e.stopPropagation()
        if (e.repeat) return
        const dock = useMotherDockStore.getState()
        if (dock.mode === 'off') dock.togglePanel()
        useAppStore.getState().setArea('projects')
        useProjectsViewStore.getState().setView('map')
        return
      }
      // Ctrl+B: alterna o painel lateral de arquivos.
      if (matchCombo(e, resolveCombo('files.togglePanel', overrides))) {
        e.preventDefault()
        e.stopPropagation()
        toggleFiles()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [overrides, toggleFiles, hasCrew])

  // Abre Configurações sob demanda (ex: error state do Terminal, renderizado pelo
  // dockview fora desta árvore — ver requestOpenSettings).
  useEffect(() => {
    const onOpen = () => setSettingsOpen(true)
    window.addEventListener('cm:open-settings', onOpen)
    return () => window.removeEventListener('cm:open-settings', onOpen)
  }, [])

  // Sessão visível/focada no renderer. Fora da área de projetos nenhuma sessão
  // está visível (null). Serve a dois consumidores: o main (supressão da
  // notificação "aguardando" — ver notifySessionWaiting) e os comandos de sessão
  // da palette.
  const activePane = area === 'projects' ? panes.find((p) => p.paneId === activePanelId) : undefined
  const activeCcSessionId = activePane?.session.ccSessionId ?? null
  // Fila de atenção, Alt+,/. e MRU casam pela chave das sessões vivas, que no Codex
  // (sem id nativo) é o sessions.id — com o cc puro a aba Codex nunca seria a atual.
  const activeLiveKey = activePane
    ? liveKeyOf(activePane.session.id, activeCcSessionId, activePane.session.provider)
    : null
  // Breadcrumb da toolbar: projeto e sessão da aba ativa. Dormindo, a sessão é
  // sintética (fora das vivas) e o título vem do store.
  const projectFocus: ProjectFocus | null = activePane
    ? {
        projectName: activePane.projectName ?? activePane.repo?.label ?? null,
        sessionId: activePane.dormant ? null : activePane.session.id,
        sessionTitle: activePane.session.title ?? null,
      }
    : null

  useEffect(() => {
    sessionsApi.setRendererFocus(activeCcSessionId)
  }, [activeCcSessionId])

  useEffect(() => {
    useAttentionStore.getState().setActiveCc(activeLiveKey)
    if (activeLiveKey) useSessionMruStore.getState().touch(activeLiveKey)
  }, [activeLiveKey])

  // Dono único da assinatura de sessões vivas (strip + overlay só leem). Snapshot
  // + stream global no mount; cleanup no unmount (StrictMode-safe no store).
  useEffect(() => {
    void startLiveWatch()
    return () => stopLiveWatch()
  }, [startLiveWatch, stopLiveWatch])

  // Popula as raízes do painel de arquivos a partir do projeto ativo: um repo por
  // vez (o usuário escolhe no seletor). O vaultPath entra só como fallback quando o
  // projeto não tem repos registrados. Re-busca quando o projeto ativo muda.
  useEffect(() => {
    if (!activeProjectId) {
      setFileRoots([])
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const [repos, projects] = await Promise.all([
          projectsApi.listRepos(activeProjectId),
          projectsApi.list(),
        ])
        if (cancelled) return
        const roots = repos.map((r) => ({
          name: r.label || r.path.split('/').pop() || r.path,
          path: r.path,
        }))
        // Sem repos: cai pro vaultPath (a pasta do projeto) pra não ficar vazio.
        if (roots.length === 0) {
          const project = projects.find((p) => p.id === activeProjectId)
          if (project?.vaultPath) {
            roots.push({
              name: project.name || project.vaultPath.split('/').pop() || project.vaultPath,
              path: project.vaultPath,
            })
          }
        }
        setFileRoots(roots)
      } catch (err) {
        console.error('[AppShell] falha ao popular roots de arquivos', err)
        if (!cancelled) setFileRoots([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [activeProjectId, setFileRoots])

  // Quando os roots repopulam (troca de projeto), realinha o seletor ao pane ativo
  // (o onDidActivePanelChange só dispara em troca de pane, não em troca de roots).
  useEffect(() => {
    syncFilesRepoToActivePane()
  }, [fileRoots, syncFilesRepoToActivePane])

  // Atalhos de pane. Priorizamos os atalhos do app sobre o xterm: o terminal só
  // intercepta copy/paste (ver Terminal.attachCustomKeyEventHandler), então estes
  // combos nunca colidem com o que o claude precisa receber. preventDefault evita
  // o default do Electron (ex: Ctrl+W fecharia a janela).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const api = apiRef.current

      // Ctrl+Tab (pane.next) / Ctrl+Shift+Tab (pane.prev): cicla o foco entre os
      // panes abertos (dockview), com wrap-around. Se o Electron capturar o Tab
      // antes, o fallback Ctrl+1..9 abaixo cobre a ciclagem direta.
      const isNext = matchCombo(e, resolveCombo('pane.next', overrides))
      const isPrev = matchCombo(e, resolveCombo('pane.prev', overrides))
      if (isNext || isPrev) {
        const panels = api?.panels ?? []
        if (panels.length > 0) {
          e.preventDefault()
          const activeId = api?.activePanel?.id
          const idx = panels.findIndex((p) => p.id === activeId)
          const base = idx < 0 ? 0 : idx
          const next = isPrev
            ? (base - 1 + panels.length) % panels.length
            : (base + 1) % panels.length
          const target = panels[next]
          target.api.setActive()
          target.focus()
        }
        return
      }

      // A área de design tem os próprios atalhos de zoom/dígitos
      // (useCanvasShortcuts); os combos de pane e de fonte do terminal abaixo
      // não podem roubá-los.
      const inDesign = useAppStore.getState().area === 'design'

      // Ctrl+1..9 (pane.focusN): foca o n-ésimo pane diretamente (fallback caso
      // Ctrl+Tab seja interceptado pelo SO/Electron). Combo fixo (não editável).
      if (
        !inDesign &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key >= '1' &&
        e.key <= '9'
      ) {
        const panels = api?.panels ?? []
        const target = panels[Number(e.key) - 1]
        if (target) {
          e.preventDefault()
          target.api.setActive()
          target.focus()
        }
        return
      }

      // Ctrl+W (pane.close): fecha o painel ativo.
      if (matchCombo(e, resolveCombo('pane.close', overrides))) {
        const id = api?.activePanel?.id
        if (id) {
          e.preventDefault()
          closePane(id)
        }
        return
      }

      // Ctrl+\ (pane.splitRight) / Ctrl+Shift+\ (pane.splitBelow): nova sessão no
      // repo do painel ativo. Os defaults usam e.code === 'Backslash' porque
      // e.key vira '|' com Shift, fazendo Ctrl+Shift+\ nunca casar com '\\'.
      const isSplitRight = matchCombo(e, resolveCombo('pane.splitRight', overrides))
      const isSplitBelow = matchCombo(e, resolveCombo('pane.splitBelow', overrides))
      if (isSplitRight || isSplitBelow) {
        const active = api?.activePanel
        const pane = active
          ? useAppStore.getState().panes.find((p) => p.paneId === active.id)
          : undefined
        if (pane) {
          e.preventDefault()
          nextPosition.current = isSplitBelow ? 'below' : 'right'
          void openSession(pane.repo, pane.projectName, pane.projectIcon, pane.projectColor)
        }
        return
      }

      // Ctrl+T (pane.newTab): nova sessão como aba no mesmo grupo do painel ativo.
      if (matchCombo(e, resolveCombo('pane.newTab', overrides))) {
        const active = api?.activePanel
        const pane = active
          ? useAppStore.getState().panes.find((p) => p.paneId === active.id)
          : undefined
        if (pane) {
          e.preventDefault()
          nextPosition.current = 'tab'
          void openSession(pane.repo, pane.projectName, pane.projectIcon, pane.projectColor)
        }
      }

      // Zoom da fonte do terminal (fontSize compartilhado por todos os panes). O
      // preventDefault evita o zoom nativo do Electron. Combos configuráveis na aba Atalhos.
      if (inDesign) return
      if (matchCombo(e, resolveCombo('terminal.zoomIn', overrides))) {
        e.preventDefault()
        void useTerminalPrefsStore.getState().zoomIn()
        return
      }
      if (matchCombo(e, resolveCombo('terminal.zoomOut', overrides))) {
        e.preventDefault()
        void useTerminalPrefsStore.getState().zoomOut()
        return
      }
      if (matchCombo(e, resolveCombo('terminal.zoomReset', overrides))) {
        e.preventDefault()
        void useTerminalPrefsStore.getState().resetZoom()
        return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closePane, openSession, overrides])

  return (
    <div className="flex h-full w-full overflow-hidden">
      <Sidebar onOpenSettings={() => setSettingsOpen(true)} />

      <div className="flex min-w-0 flex-1 flex-col">
        <TitleBar onOpenPalette={() => setPaletteOpen(true)} projectFocus={projectFocus} />

        {/* pb: o quanto o Pista expandido em repouso cobre (--pista-overlap, que o
            PistaDock publica nesta coluna). Num lugar só: toda área, e o que nela
            ancora em bottom-0, termina acima do painel. Em Projetos é zero. */}
        <div
          ref={setContentRow}
          data-content-row
          className="flex min-h-0 flex-1 pb-[var(--pista-overlap,0px)]"
        >
          {/* key={area}: cada troca remonta o invólucro e a entrada toca de novo. O
              boundary daqui segura a área que quebra sem levar junto a toolbar
              (controles da janela) nem os terminais. */}
          {area !== 'projects' && (
            <div
              key={area}
              data-testid="area-view"
              className="flex min-h-0 min-w-0 flex-1 overflow-hidden animate-area-in"
            >
              <ErrorBoundary>
                <AreaView area={area} />
              </ErrorBoundary>
            </div>
          )}

          {/* O bloco de projetos fica sempre montado (dockview/xterm vivo), apenas
              escondido quando outra área está ativa. Colapsado: a lista de projetos
              some e um botão estreito encostado na Sidebar a reabre. */}
          {area === 'projects' &&
            (sidebarCollapsed ? (
              <div className="flex w-g10 shrink-0 flex-col items-center border-r border-[var(--color-border)] bg-[var(--color-surface)] py-g3">
                <button
                  type="button"
                  onClick={toggleSidebar}
                  title="Expandir barra lateral"
                  aria-label="Expandir barra lateral"
                  className="flex size-g7 items-center justify-center rounded-control text-[var(--color-text-dim)] transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] hover:text-[var(--color-text)] focus-ring"
                >
                  <Icon as={PanelLeftOpen} size={16} />
                </button>
              </div>
            ) : (
              <ProjectsSidebar />
            ))}

          {/* Só opacidade: o fade reinicia quando o `hidden` sai, sem remontar nada. */}
          <main
            className={`flex min-w-0 flex-1 flex-col overflow-hidden ${area === 'projects' ? 'animate-fade-in' : 'hidden'}`}
          >
            {restoreBlocked && (
              <div
                className="flex items-center justify-between gap-g3 border-b px-g4 py-g2 text-ui"
                style={{
                  borderColor: 'var(--color-border)',
                  background: 'var(--color-bg-elevated, var(--color-bg))',
                  color: 'var(--color-text-dim)',
                }}
              >
                <span>Houve um problema ao restaurar as sessões anteriores.</span>
                <button
                  type="button"
                  onClick={() => void retryRestore()}
                  className="rounded-control px-g2 py-g1 text-label focus-ring"
                  style={{ background: 'var(--color-border)', color: 'var(--color-text)' }}
                >
                  Restaurar sessões
                </button>
              </div>
            )}
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border)]">
              <button
                type="button"
                onClick={toggleFiles}
                title="Alternar painel de arquivos (Ctrl+B)"
                aria-label="Alternar painel de arquivos (Ctrl+B)"
                className={`m-g1 flex size-g7 items-center justify-center rounded-control transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] focus-ring ${
                  filesOpen ? 'text-[var(--color-text)]' : 'text-[var(--color-text-dim)]'
                }`}
              >
                <Icon as={FolderTree} size={16} />
              </button>
              <ProjectsViewToggle />
            </div>
            <div className="flex min-h-0 flex-1">
              {filesOpen && <FilesPanel />}
              <div className="relative min-h-0 flex-1">
                {panes.length === 0 && projectsView === 'terminals' && (
                  <EmptyMain overrides={overrides} />
                )}
                {/* Por cima do dockview, que segue montado (xterm/PTY vivos por trás). */}
                {area === 'projects' && projectsView === 'map' && (
                  <div id={MAP_DOCK_HOST_ID} className="absolute inset-0 z-20 bg-[var(--color-bg)]">
                    <SessionMap />
                  </div>
                )}
                <DockviewReact
                  className="absolute inset-0"
                  theme={themeAbyss}
                  components={components}
                  tabComponents={tabComponents}
                  defaultRenderer="always"
                  onReady={onReady}
                />
              </div>
            </div>
          </main>

          {/* Irmão de <main>, não filho: o bloco de projetos fica `hidden` fora da
              área projects, e o dock precisa continuar visível em qualquer área (as
              filhas seguem trabalhando enquanto você olha métricas/features). Fica
              na linha do conteúdo: acima do Pista e sem empurrar os controles da
              janela para longe do canto. */}
          <CrewDock />
        </div>

        {/* Rodapé em todas as áreas. A altura medida daqui recua a pilha de toasts. */}
        <div ref={setPistaSlot} data-pista-slot className="shrink-0">
          {/* Boundary próprio: um card que quebra não leva junto o shell. */}
          <ErrorBoundary fallback={<PistaFallback />}>
            <PistaDock
              context={area === 'projects' ? 'projects' : 'other'}
              onOpenSwitcher={() => setSwitcherOpen(true)}
              onNewSession={() => setNewSessionOpen(true)}
              activePaneId={activePanelId}
            />
          </ErrorBoundary>
        </div>
      </div>

      {/* Quick look da filha em foco: overlay por cima de tudo, no padrão do
          SessionSwitcher (o dockview segue montado por trás, nenhuma pane nasce). */}
      <CrewPeek />
      <AttentionHud />
      <SessionLinkHud />

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <HandoffApprovalDialog />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onOpenSettings={() => setSettingsOpen(true)}
        activeCcSessionId={activeCcSessionId}
      />
      <SessionSwitcher open={switcherOpen} onClose={() => setSwitcherOpen(false)} />
      <FeatureSwitcher />
      <QuickComposer />
      <NewSessionFlow open={newSessionOpen} onClose={() => setNewSessionOpen(false)} />
      <div
        data-testid="toast-stack"
        className="pointer-events-none fixed flex flex-col items-end gap-g2"
        style={toastStyle}
        hidden={toastPlacement.hidden}
      >
        {/* O card de update é um card da pilha: conta no teto e no "+N" (no mapa
            estreito, solto, ficava à vista em cima dos cartões). */}
        <NotificationToast
          maxVisible={toastPlacement.maxVisible}
          expandable={toastPlacement.expandable}
          pinned={updateShown ? <UpdateToast /> : undefined}
        />
      </div>
    </div>
  )
}

// As áreas lazy fora de projetos: uma por vez, cada uma com o próprio <Suspense>.
function AreaView({ area }: { area: Area }) {
  switch (area) {
    case 'overview':
      return <OverviewArea />
    case 'room':
      return <FeatureRoom />
    case 'features':
      return <FeaturesArea />
    case 'objectives':
      return <ObjectivesArea />
    case 'tasks':
      return <TasksArea />
    case 'handoffs':
      return <HandoffsPanel />
    case 'design':
      return <DesignArea />
    case 'diagrams':
      return <DiagramsArea />
    case 'architecture':
      return <ArchitectureArea />
    case 'cc-configs':
      return <CcConfigsArea />
    case 'metrics':
      return <MetricsArea />
    case 'projects':
      return null
  }
}

// Uma linha no lugar do Pista quebrado: o fallback padrão é uma tela cheia.
function PistaFallback() {
  return (
    <div
      role="alert"
      className="flex items-center gap-g3 border-t border-[var(--color-border)] px-g4 py-g2 text-label text-[var(--color-text-dim)]"
    >
      <span>O Pista falhou ao renderizar.</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="focus-ring rounded-control px-g2 py-g1 text-[var(--color-text)] hover:bg-[var(--color-fill-hover)]"
      >
        Recarregar
      </button>
    </div>
  )
}

function EmptyKbd({ combo }: { combo: Combo }) {
  return (
    <kbd className="rounded-control border border-[var(--color-border)] bg-[var(--color-surface-2)] px-g1 py-g0h font-mono text-caption text-[var(--color-text)]">
      {formatCombo(combo)}
    </kbd>
  )
}

function EmptyMain({ overrides }: { overrides: Parameters<typeof resolveCombo>[1] }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex h-full items-center justify-center">
      <div className="max-w-g80 text-center text-ui text-[var(--color-text-dim)]">
        <div className="mb-g4 text-display opacity-60">⌨</div>
        <div className="mb-g2 text-headline text-[var(--color-text)]">Nenhuma sessão aberta</div>
        <div>
          <EmptyKbd combo={resolveCombo('session.new', overrides)} /> abre uma sessão nova; ou
          escolha um repo na barra lateral.
        </div>
        <div className="mt-g3 text-label">
          <EmptyKbd combo={resolveCombo('palette.toggle', overrides)} /> busca sessões, features e
          tarefas
        </div>
      </div>
    </div>
  )
}
