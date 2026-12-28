import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron'
import { parseBootArg } from '../../shared/boot-prefs'
import type {
  Api,
  CreateProjectInput,
  CreateRepoInput,
  UpdateProjectInput,
  UpdateRepoInput,
  ReorderReposInput,
  SpawnSessionInput,
  ResumeSessionInput,
  WakeRequest,
  DormantBecameLiveEvent,
  ScopeOomEvent,
  PtyExitEvent,
  SessionFeatureChangedEvent,
  SessionActivity,
  GlobalActivityBatch,
  PaneSnapshot,
  UpdateStatus,
  UsageStatus,
  NotificationEvent,
  MetricsWindow,
  MetricsScanProgress,
  Feature,
  CreateFeatureInput,
  UpdateFeatureInput,
  UpdateFeatureSectionInput,
  AppendFeatureFixedNoteInput,
  SetFeatureReposInput,
  SetFeatureFocusInput,
  MergeFeatureDuplicateInput,
  SetFeatureObjectiveLinksInput,
  FeatureSynthError,
  SetPulseInput,
  AppendLedgerInput,
  ListLedgerOpts,
  DeclareMetricInput,
  RecordMetricPointInput,
  CreateRepoDependencyInput,
  UpdateRepoDependencyInput,
  SetRepoHubInput,
  ConnectHubToAllInput,
  AdoptSessionInput,
  CreateManualHandoffInput,
  HandoffOutcome,
  DistillBatonInput,
  PassBatonInput,
  PassBatonResult,
  Session,
  BatonChildrenMissed,
  HandoffStatus,
  ObjectiveListFilter,
  CreateObjectiveInput,
  UpdateObjectiveInput,
  CreateKeyResultInput,
  UpdateKeyResultInput,
  TaskListFilter,
  TaskParentType,
  TaskLink,
  CreateTaskInput,
  UpdateTaskInput,
  DiagramLibraryItem,
  DiagramListFilter,
  DiagramLink,
  DiagramAuthor,
  CreateDiagramFolderInput,
  CreateDiagramInput,
  UpdateDiagramFolderInput,
  UpdateDiagramSceneInput,
  SyncConfigureInput,
  SyncResolveConflictInput,
  SyncSetProjectsRootInput,
  ChatTranscriptTail,
  ChatTranscriptUpdate,
  McpAddInput,
  McpRemoveInput,
  VoiceSummaryEvent,
  ImportSelection,
  DesignListFilter,
  CreateDesignDocumentInput,
  UpdateDesignDocumentInput,
  CreateDesignPageInput,
  UpdateDesignPageInput,
  CreateDesignArtboardInput,
  DuplicateDesignArtboardInput,
  ApplyDesignOpsInput,
  DesignAssetUploadInput,
  DesignLink,
  DesignSelection,
  DesignExportInput,
  DesignPdfInput,
  DesignPngBatchInput,
  DesignAskInput,
  CreateDesignFolderInput,
  UpdateDesignFolderInput,
  SessionAutoTitledEvent,
  SessionRenamedEvent,
} from '../../shared/types/ipc'
import { createGraphClient } from './session-graph'
import type { GraphSnapshot, GraphUpdate } from '../../shared/session-graph-patch'
import type {
  ImportMotherPinsInput,
  MotherPin,
  MotherRestartEvent,
  PromoteMotherInput,
  SetMotherPinInput,
} from '../../shared/types/mother-pins'
import type { AnswerHandoffRequestInput } from '../../shared/types/handoff-request'
import type { AttentionItem } from '../../shared/types/attention'
import type { SessionLinkPulse } from '../../shared/types/session-link-pulse'
import type { CanvasUpdatedEvent } from '../../shared/types/canvas'
import type { PaneCheckRequest, SessionHibernatedEvent } from '../../shared/hibernate'
import type {
  PromptQueueSnapshot,
  ScreenTailUpdate,
  SendPromptInput,
} from '../../shared/types/send-prompt'
import { createBacklogRequests } from './backlog-request'
import { createPtyDataDispatch } from './pty-data-dispatch'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

// Rascunho síncrono: o main devolve {ok, value} ou {ok:false, error}; aqui vira
// retorno ou throw, como o invoke.
function draftSync<T>(channel: string, arg: unknown): T {
  const res = ipcRenderer.sendSync(channel, arg) as
    { ok: true; value: T } | { ok: false; error: string }
  if (!res.ok) throw new Error(res.error)
  return res.value
}

function subscribe<T>(channel: string, handler: (event: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => handler(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const backlogRequests = createBacklogRequests(ipcRenderer)
const ptyDataDispatch = createPtyDataDispatch(ipcRenderer)

const graphClient = createGraphClient(
  () => invoke<GraphSnapshot>('session-graph:get'),
  (receive) => subscribe<GraphUpdate>('session-graph:updated', receive),
)

const api: Api = {
  boot: parseBootArg(process.argv),
  projects: {
    list: () => invoke('projects:list'),
    create: (input: CreateProjectInput) => invoke('projects:create', input),
    update: (input: UpdateProjectInput) => invoke('projects:update', input),
    delete: (id: string) => invoke('projects:delete', id),
    reorder: (ids: string[]) => invoke('projects:reorder', ids),
    listRepos: (projectId: string) => invoke('projects:repos:list', projectId),
    createRepo: (input: CreateRepoInput) => invoke('projects:repos:create', input),
    updateRepo: (input: UpdateRepoInput) => invoke('projects:repos:update', input),
    deleteRepo: (id: string) => invoke('projects:repos:delete', id),
    reorderRepos: (input: ReorderReposInput) => invoke('projects:repos:reorder', input),
    listAllRepos: () => invoke('projects:repos:list-all'),
  },
  sessions: {
    spawn: (input: SpawnSessionInput) => invoke('sessions:spawn', input),
    resume: (input: ResumeSessionInput) => invoke('sessions:resume', input),
    isResumable: (ccSessionId) => invoke('sessions:is-resumable', ccSessionId),
    currentIds: (sessionIds) => invoke('sessions:current-ids', sessionIds),
    listByRepo: (repoId) => invoke('sessions:list-by-repo', repoId),
    listByFeature: (featureId) => invoke('sessions:list-by-feature', featureId),
    listFeatureIndex: () => invoke('sessions:list-feature-index'),
    getBacklog: (sessionId) => backlogRequests.get(sessionId),
    write: (sessionId, data) => invoke('sessions:write', sessionId, data),
    saveImage: (sessionId, bytes, mime) => invoke('sessions:save-image', sessionId, bytes, mime),
    getDraft: (key) => invoke('sessions:get-draft', key),
    saveDraft: (draft) => invoke('sessions:save-draft', draft),
    writeDraft: (draft) => ipcRenderer.send('sessions:write-draft', draft),
    clearDraft: (key) => invoke('sessions:clear-draft', key),
    adoptDraft: (target) => invoke('sessions:adopt-draft', target),
    clearSessionDrafts: (target) => invoke('sessions:clear-session-drafts', target),
    gcDrafts: (openPanes) => invoke('sessions:gc-drafts', openPanes),
    getDraftSync: (key) => draftSync('sessions:get-draft-sync', key),
    saveDraftSync: (draft) => draftSync('sessions:save-draft-sync', draft),
    onDraftFlushRequest: (handler) => subscribe<string>('composer:flush-request', handler),
    draftFlushDone: (requestId) => ipcRenderer.send('composer:flush-done', requestId),
    resize: (sessionId, cols, rows) => invoke('sessions:resize', sessionId, cols, rows),
    kill: (sessionId) => invoke('sessions:kill', sessionId),
    rename: (sessionId, title) => invoke('sessions:rename', sessionId, title),
    setFeature: (sessionId, featureId) => invoke('sessions:set-feature', sessionId, featureId),
    list: () => invoke('sessions:list'),
    onSessionData: (sessionId, handler) => ptyDataDispatch.onSessionData(sessionId, handler),
    onExit: (handler) => subscribe<PtyExitEvent>('pty:exit', handler),
    onFeatureChanged: (handler) =>
      subscribe<SessionFeatureChangedEvent>('session:feature-changed', handler),
    watchActivity: (ccSessionId) => invoke('session:activity:watch', ccSessionId),
    unwatchActivity: (ccSessionId) => invoke('session:activity:unwatch', ccSessionId),
    onActivity: (handler) => subscribe<SessionActivity>('session:activity', handler),
    listLiveGlobal: () => invoke('sessions:list-live-global'),
    codexModels: () => invoke('sessions:codex-models'),
    codexNativeState: (id) => invoke('sessions:codex-native-state', id),
    onCodexNativeChanged: (handler) => subscribe<string>('sessions:codex-native-changed', handler),
    codexSend: (id, text) => invoke('sessions:codex-send', id, text),
    codexInterrupt: (id) => invoke('sessions:codex-interrupt', id),
    codexAnswer: (id, key, decision) => invoke('sessions:codex-answer', id, key, decision),
    codexMessages: (sessionId) => invoke('sessions:codex-messages', sessionId),
    codexHistory: () => invoke('sessions:codex-history'),
    resumeCodex: (sessionId, source) => invoke('sessions:resume-codex', sessionId, source),
    listEndedGlobal: () => invoke('sessions:list-ended-global'),
    watchGlobalActivity: () => {
      void invoke('session:activity:watch-global')
    },
    unwatchGlobalActivity: () => {
      void invoke('session:activity:unwatch-global')
    },
    onGlobalActivity: (handler) =>
      subscribe<GlobalActivityBatch>('session:activity:global', handler),
    attentionMenu: (sessionId) => invoke('sessions:attention-menu', sessionId),
    attentionRespond: (input) => invoke('sessions:attention-respond', input),
    attentionDebug: () => invoke('sessions:attention-debug'),
    setRendererFocus: (ccSessionId) => {
      void invoke('sessions:renderer-focus', ccSessionId)
    },
    restorePlan: (ccSessionIds) => invoke('sessions:restore-plan', ccSessionIds),
    dormantSync: (panes) => invoke('sessions:dormant-sync', panes),
    onWakeRequest: (handler) => subscribe<WakeRequest>('sessions:wake-request', handler),
    wakeResult: (result) => invoke('sessions:wake-result', result),
    onDormantBecameLive: (handler) =>
      subscribe<DormantBecameLiveEvent>('sessions:dormant-became-live', handler),
    hibernateStats: () => invoke('sessions:hibernate-stats'),
    onHibernated: (handler) => subscribe<SessionHibernatedEvent>('sessions:hibernated', handler),
    onAutoTitled: (handler) => subscribe<SessionAutoTitledEvent>('session:auto-titled', handler),
    onRenamed: (handler) => subscribe<SessionRenamedEvent>('session:renamed', handler),
    onPaneCheckRequest: (handler) =>
      subscribe<PaneCheckRequest>('sessions:pane-check-request', handler),
    paneCheckResult: (result) => invoke('sessions:pane-check-result', result),
    paneClosed: (sessionId) => invoke('sessions:pane-closed', sessionId),
    onOom: (handler) => subscribe<ScopeOomEvent>('sessions:oom', handler),
    scopeStats: () => invoke('sessions:scope-stats'),
  },
  chat: {
    getTranscript: (sessionId) => invoke('chat:get-transcript', sessionId),
    readPlanFile: (path) => invoke('chat:read-plan-file', path),
    noteFallback: (kind, reason) => invoke('chat:note-fallback', { kind, reason }),
    watch: (sessionId) => {
      void invoke('chat:watch', sessionId)
    },
    unwatch: (sessionId) => {
      void invoke('chat:unwatch', sessionId)
    },
    onTranscriptUpdate: (handler) =>
      subscribe<ChatTranscriptUpdate>('chat:transcript-update', handler),
    watchTail: (sessionId) => {
      void invoke('chat:watch-tail', sessionId)
    },
    unwatchTail: (sessionId) => {
      void invoke('chat:unwatch-tail', sessionId)
    },
    onTranscriptTail: (handler) => subscribe<ChatTranscriptTail>('chat:transcript-tail', handler),
  },
  shell: {
    openPath: (path: string) => invoke('shell:open-path', path),
    openExternal: (url: string) => invoke('shell:open-external', url),
  },
  app: {
    getInfo: () => invoke('app:get-info'),
  },
  gpu: {
    status: () => invoke('gpu:status'),
    setDisabled: (disabled: boolean) => invoke('gpu:set-disabled', disabled),
    setOzone: (ozone: boolean) => invoke('gpu:set-ozone', ozone),
    relaunch: () => invoke('app:relaunch'),
    onResumed: (handler) => subscribe('gpu:resumed', handler),
    onCrashed: (handler) => subscribe('gpu:crashed', handler),
  },
  dialog: {
    openDirectory: () => invoke('dialog:open-directory'),
  },
  prefs: {
    get: <T>(key: string) => invoke<T | null>('prefs:get', { key }),
    set: (key: string, value: unknown) => invoke('prefs:set', { key, value }),
  },
  voice: {
    transcribe: (bytes: Uint8Array, mime: string) => invoke('voice:transcribe', { bytes, mime }),
    condense: (text: string) => invoke('voice:condense', { text }),
    configStatus: () => invoke('voice:config-status'),
    tts: (text: string) => invoke('voice:tts', { text }),
    autoSummarySet: (ccSessionId: string, enabled: boolean) =>
      invoke('voice:auto-summary:set', { ccSessionId, enabled }),
    autoSummaryGet: (ccSessionId: string) => invoke('voice:auto-summary:get', { ccSessionId }),
    summarizeNow: (ccSessionId: string) => invoke('voice:summarize-now', { ccSessionId }),
    onSummary: (handler) => subscribe<VoiceSummaryEvent>('voice:summary', handler),
  },
  secrets: {
    status: () => invoke('secrets:env:status'),
    list: () => invoke('secrets:env:list'),
    reveal: (key: string) => invoke('secrets:env:reveal', { key }),
    set: (key: string, value: string) => invoke('secrets:env:set', { key, value }),
    remove: (key: string) => invoke('secrets:env:delete', { key }),
    rename: (from: string, to: string) => invoke('secrets:env:rename', { from, to }),
    importScan: () => invoke('secrets:import:scan'),
    importApply: (selections: ImportSelection[]) => invoke('secrets:import:apply', { selections }),
    servicesStatus: () => invoke('secrets:services:status'),
  },
  vault: {
    getRoot: () => invoke('vault:get-root'),
    isConfigured: () => invoke('vault:is-configured'),
    setRoot: (root: string) => invoke('vault:set-root', { root }),
    ensureDir: (path: string) => invoke('vault:ensure-dir', { path }),
    isInside: (vaultPath: string, target: string) =>
      invoke('vault:is-inside', { vaultPath, target }),
    listUntracked: (projectId: string) => invoke('vault:list-untracked', { projectId }),
  },
  fs: {
    listDir: (path: string) => invoke('fs:list-dir', { path }),
    readFile: (path: string) => invoke('fs:read-file', { path }),
    writeFile: (path: string, content: string) => invoke('fs:write-file', { path, content }),
  },
  repo: {
    moveIntoVault: (source: string, vaultPath: string, label: string) =>
      invoke('repo:move-into-vault', { source, vaultPath, label }),
    symlinkIntoVault: (source: string, vaultPath: string, label: string) =>
      invoke('repo:symlink-into-vault', { source, vaultPath, label }),
    removeSymlink: (target: string) => invoke('repo:remove-symlink', { target }),
    cloneUrl: (url: string, vaultPath: string) => invoke('repo:clone-url', { url, vaultPath }),
    createBlank: (vaultPath: string, name: string, gitInit: boolean) =>
      invoke('repo:create-blank', { vaultPath, name, gitInit }),
    listMissing: () => invoke('repos:list-missing'),
    cloneMissing: () => invoke('repos:clone-missing'),
    pullAll: () => invoke('repos:pull-all'),
    pullOne: (selector: { repoId?: string; path?: string }) => invoke('repos:pull-one', selector),
    lastPullRun: () => invoke('repos:last-run'),
  },
  workspace: {
    getActive: () => invoke('workspace:get-active'),
    setActive: (projectId: string | null) => invoke('workspace:set-active', { projectId }),
    savePanes: (panes: PaneSnapshot[]) => invoke('workspace:save-panes', { panes }),
    saveLayout: (layout: string | null) => invoke('workspace:save-layout', { layout }),
    getBootState: () => invoke('workspace:get-boot-state'),
    bumpRestoreAttempts: () => invoke('workspace:bump-restore-attempts'),
    resetRestoreAttempts: () => invoke('workspace:reset-restore-attempts'),
  },
  ccConfigs: {
    read: () => invoke('cc:read-configs'),
    listLauncherItems: () => invoke('cc:list-launcher-items'),
  },
  ccPlugins: {
    list: () => invoke('cc:plugins:list'),
    available: () => invoke('cc:plugins:available'),
    details: (name: string) => invoke('cc:plugins:details', { name }),
    action: (action, name) => invoke('cc:plugins:action', { action, name }),
  },
  ccSettings: {
    read: (scope) => invoke('cc:settings:read', scope),
    write: (input) => invoke('cc:settings:write', input),
    readClaudeMd: () => invoke('cc:claude-md:read'),
    writeClaudeMd: (content: string) => invoke('cc:claude-md:write', { content }),
    listRules: () => invoke('cc:rules:list'),
    readRule: (relPath: string) => invoke('cc:rules:read', { relPath }),
    listHooks: () => invoke('cc:hooks:list'),
    disableHook: (event, index, entry) => invoke('cc:hooks:disable', { event, index, entry }),
    enableHook: (event, disabledIndex) => invoke('cc:hooks:enable', { event, disabledIndex }),
    readKeybindings: () => invoke('cc:keybindings:read'),
    writeKeybindings: (content: string) => invoke('cc:keybindings:write', { content }),
    readStatuslineScript: () => invoke('cc:statusline-script:read'),
    writeStatuslineScript: (content: string) => invoke('cc:statusline-script:write', { content }),
  },
  updates: {
    getStatus: () => invoke('updates:get-status'),
    check: () => invoke('updates:check'),
    onStatus: (handler) => subscribe<UpdateStatus>('update:status', handler),
    apply: () => invoke('updates:apply'),
    install: () => invoke('updates:install'),
    openRelease: () => invoke('updates:open-release'),
    openDownloads: () => invoke('updates:open-downloads'),
  },
  usage: {
    get: () => invoke('usage:get'),
    getCodex: () => invoke('usage:codex'),
    refresh: () => invoke('usage:refresh'),
    onStatus: (handler) => subscribe<UsageStatus>('usage:status', handler),
  },
  metrics: {
    get: (window: MetricsWindow) => invoke('metrics:get', window),
    refresh: () => invoke('metrics:refresh'),
    onProgress: (handler) => subscribe<MetricsScanProgress>('metrics:progress', handler),
  },
  features: {
    list: (projectId?: string) => invoke('features:list', projectId),
    listWithStats: (opts?: { includeArchived?: boolean; includeDrafts?: boolean }) =>
      invoke('features:list-with-stats', opts),
    get: (id: string) => invoke('features:get', id),
    create: (input: CreateFeatureInput) => invoke('features:create', input),
    update: (input: UpdateFeatureInput) => invoke('features:update', input),
    archive: (id: string) => invoke('features:archive', id),
    setRepos: (input: SetFeatureReposInput) => invoke('features:set-repos', input),
    setObjectiveLinks: (input: SetFeatureObjectiveLinksInput) =>
      invoke('features:set-objective-links', input),
    listObjectiveLinks: (featureId: string) => invoke('features:list-objective-links', featureId),
    backfill: () => invoke('features:backfill'),
    setFocus: (input: SetFeatureFocusInput) => invoke('features:set-focus', input),
    dismissDuplicate: (featureId: string) => invoke('features:dismiss-duplicate', featureId),
    mergeDuplicate: (input: MergeFeatureDuplicateInput) =>
      invoke('features:merge-duplicate', input),
    updateSection: (input: UpdateFeatureSectionInput) => invoke('features:updateSection', input),
    appendFixedNote: (input: AppendFeatureFixedNoteInput) =>
      invoke('features:appendFixedNote', input),
    synthesizeNow: (featureId: string) => invoke('features:synthesizeNow', featureId),
    onUpdated: (handler) => subscribe<Feature>('feature:updated', handler),
    onSynthError: (handler) => subscribe<FeatureSynthError>('feature:synth-error', handler),
  },
  loop: {
    snapshot: (featureId: string) => invoke('loop:snapshot', featureId),
    setPulse: (input: SetPulseInput) => invoke('loop:pulse-set', input),
    pulseHistory: (featureId: string, limit?: number) =>
      invoke('loop:pulse-history', featureId, limit),
    appendLedger: (input: AppendLedgerInput) => invoke('loop:ledger-append', input),
    listLedger: (featureId: string, opts?: ListLedgerOpts) =>
      invoke('loop:ledger-list', featureId, opts),
    declareMetric: (input: DeclareMetricInput) => invoke('loop:metric-declare', input),
    recordMetricPoint: (input: RecordMetricPointInput) => invoke('loop:metric-record', input),
    onUpdated: (handler) => subscribe<{ featureId: string }>('loop:updated', handler),
  },
  repoDeps: {
    list: (projectId: string) => invoke('repo-deps:list', projectId),
    listAll: () => invoke('repo-deps:list-all'),
    create: (input: CreateRepoDependencyInput) => invoke('repo-deps:create', input),
    update: (input: UpdateRepoDependencyInput) => invoke('repo-deps:update', input),
    delete: (input: { id: string; projectId: string }) => invoke('repo-deps:delete', input),
    setRepoPosition: (input: { repoId: string; x: number; y: number; projectId: string }) =>
      invoke('repos:set-position', input),
    setRepoHub: (input: SetRepoHubInput) => invoke('repos:set-hub', input),
    connectHubToAll: (input: ConnectHubToAllInput) => invoke('repo-deps:connect-hub-to-all', input),
    onUpdated: (handler) => subscribe<{ projectId: string | null }>('repo-deps:updated', handler),
  },
  handoffs: {
    list: (opts?: { status?: HandoffStatus | HandoffStatus[] }) => invoke('handoffs:list', opts),
    get: (id: string) => invoke('handoffs:get', id),
    approve: (input: { id: string; composedPrompt?: string }) => invoke('handoffs:approve', input),
    createManual: (input: CreateManualHandoffInput) => invoke('handoffs:create-manual', input),
    adoptSession: (input: AdoptSessionInput) => invoke('handoffs:adopt-session', input),
    reject: (id: string) => invoke('handoffs:reject', id),
    markRunning: (input: { id: string; childSessionId: string }) =>
      invoke('handoffs:mark-running', input),
    fail: (input: { id: string; error: string }) => invoke('handoffs:fail', input),
    sendMessage: (input: { id: string; text: string }) => invoke('handoffs:send-message', input),
    answerRequest: (input: AnswerHandoffRequestInput) => invoke('handoffs:answer-request', input),
    dismissAttention: (input: { dedupKey: string; requestId?: string }) =>
      invoke('handoffs:dismiss-attention', input),
    snoozeAttention: (input: { dedupKey: string; requestId?: string; until: number }) =>
      invoke('handoffs:snooze-attention', input),
    setOutcome: (input: { id: string; outcome: HandoffOutcome }) =>
      invoke('handoffs:set-outcome', input),
    dismiss: (id: string) => invoke('handoffs:dismiss', id),
    undismiss: (id: string) => invoke('handoffs:undismiss', id),
    release: (id: string) => invoke('handoffs:release', id),
    setChildEnded: (input: { sessionId: string; ended: boolean }) =>
      invoke('handoffs:set-child-ended', input),
    learnChildRule: (input: { tool?: string; command?: string }) =>
      invoke('handoffs:learn-child-rule', input),
    childLink: (sessionId: string) => invoke('handoffs:child-link', sessionId),
    relinkChild: (input: { sessionId: string; motherSessionId?: string }) =>
      invoke('handoffs:relink-child', input),
    setMother: (input: { id: string; motherSessionId: string }) =>
      invoke('handoffs:set-mother', input),
    detachChild: (sessionId: string) => invoke('handoffs:detach-child', sessionId),
    resume: (id: string) => invoke('handoffs:resume', id),
    wakeChild: (id: string) => invoke('handoffs:wake-child', id),
    isResumable: (id: string) => invoke('handoffs:is-resumable', id),
    spawnContext: (id: string) => invoke('handoffs:spawn-context', id),
    onUpdated: (handler) => subscribe<unknown>('handoff:updated', handler),
  },
  aiMemory: {
    query: (sessionId, query) => invoke('ai-memory:query', sessionId, query),
  },
  baton: {
    distill: (input: DistillBatonInput) => invoke('baton:distill', input),
    pass: (input: PassBatonInput, onConnecting?: (session: Session) => void) => {
      if (!onConnecting) return invoke<PassBatonResult>('baton:pass', input)
      // Listener por solicitação, inclusive se houver dois diálogos em janelas diferentes.
      const request = crypto.randomUUID()
      const off = subscribe<Session>(`baton:connecting:${request}`, onConnecting)
      return invoke<PassBatonResult>('baton:pass', input, request).finally(off)
    },
    cancelConnection: (id) => invoke('baton:cancel-connection', id),
    onChildrenMissed: (handler) => subscribe<BatonChildrenMissed>('baton:children-missed', handler),
  },
  motherPins: {
    list: () => invoke('mother-pins:list'),
    set: (input: SetMotherPinInput) => invoke('mother-pins:set', input),
    importLegacy: (input: ImportMotherPinsInput) => invoke('mother-pins:import', input),
    promote: (input: PromoteMotherInput) => invoke('mother-pins:promote', input),
    restartNow: (sessionId: string) => invoke('mother-pins:restart-now', sessionId),
    inherit: (input: { fromKey: string; sessionId: string }) =>
      invoke('mother-pins:inherit', input),
    onUpdated: (handler) => subscribe<MotherPin[]>('mother-pins:updated', handler),
    onRestart: (handler) => subscribe<MotherRestartEvent>('mother-pins:restart', handler),
  },
  sessionGraph: {
    get: graphClient.get,
    handoffEvents: (input: { handoffId: string }) => invoke('handoff-events:list', input),
    onUpdated: graphClient.onUpdated,
    onLinkPulse: (handler) => subscribe<SessionLinkPulse>('session-link:pulse', handler),
  },
  attention: {
    list: () => invoke('attention:list'),
    debug: () => invoke('attention:debug'),
    onChanged: (handler) => subscribe<AttentionItem[]>('attention:changed', handler),
  },
  room: {
    get: (featureId) => invoke('room:get', featureId),
    onChanged: (handler) => subscribe<{ featureId: string | null }>('room:changed', handler),
    motherPreflight: (featureId, repoId) => invoke('room:mother-preflight', featureId, repoId),
    startMother: (input) => invoke('room:start-mother', input),
  },
  canvas: {
    get: (input) => invoke('canvas:get', input),
    setPositions: (input) => invoke('canvas:set-positions', input),
    setViewStates: (input) => invoke('canvas:set-view-states', input),
    clearPositions: (input) => invoke('canvas:clear-positions', input),
    createNote: (input) => invoke('canvas:note-create', input),
    updateNote: (input) => invoke('canvas:note-update', input),
    deleteNote: (input) => invoke('canvas:note-delete', input),
    createGroup: (input) => invoke('canvas:group-create', input),
    updateGroup: (input) => invoke('canvas:group-update', input),
    deleteGroup: (input) => invoke('canvas:group-delete', input),
    setSessionGroup: (input) => invoke('canvas:session-group-set', input),
    setPurpose: (input) => invoke('canvas:purpose-set', input),
    summarize: (input) => invoke('canvas:summarize', input),
    onUpdated: (handler) => subscribe<CanvasUpdatedEvent>('canvas:updated', handler),
  },
  sendTo: {
    send: (input: SendPromptInput) => invoke('sessions:send-prompt', input),
    cancel: (id: string) => invoke('prompt-queue:cancel', { id }),
    resend: (id: string) => invoke('prompt-queue:resend', { id }),
    queue: () => invoke('prompt-queue:list'),
    preview: (sessionId: string) => invoke('sessions:screen-preview', { sessionId }),
    subscribeTail: (sessionIds: string[]) => invoke('sessions:tail-subscribe', { sessionIds }),
    onTail: (handler) => subscribe<ScreenTailUpdate>('sessions:tail', handler),
    listRepoFiles: (cwd: string) => invoke('fs:list-repo-files', { cwd }),
    onQueueUpdated: (handler) => subscribe<PromptQueueSnapshot>('prompt-queue:updated', handler),
  },
  objectives: {
    list: (filter?: ObjectiveListFilter) => invoke('objectives:list', filter),
    get: (id: string) => invoke('objectives:get', id),
    overview: () => invoke('objectives:overview'),
    create: (input: CreateObjectiveInput) => invoke('objectives:create', input),
    update: (input: UpdateObjectiveInput) => invoke('objectives:update', input),
    archive: (id: string) => invoke('objectives:archive', id),
    createKeyResult: (input: CreateKeyResultInput) => invoke('objectives:kr-create', input),
    updateKeyResult: (input: UpdateKeyResultInput) => invoke('objectives:kr-update', input),
    deleteKeyResult: (id: string) => invoke('objectives:kr-delete', id),
    onUpdated: (handler) => subscribe<unknown>('objective:updated', handler),
  },
  tasks: {
    list: (filter?: TaskListFilter) => invoke('tasks:list', filter),
    get: (id: string) => invoke('tasks:get', id),
    listByParent: (parentType: TaskParentType, parentId: string) =>
      invoke('tasks:list-by-parent', parentType, parentId),
    create: (input: CreateTaskInput) => invoke('tasks:create', input),
    update: (input: UpdateTaskInput) => invoke('tasks:update', input),
    delete: (id: string) => invoke('tasks:delete', id),
    setLinks: (taskId: string, links: TaskLink[]) => invoke('tasks:set-links', taskId, links),
    reorder: (taskId: string, position: number) => invoke('tasks:reorder', taskId, position),
    onUpdated: (handler) => subscribe<unknown>('task:updated', handler),
  },
  diagrams: {
    list: (filter?: DiagramListFilter) => invoke('diagrams:list', filter),
    get: (id: string) => invoke('diagrams:get', id),
    create: (input: CreateDiagramInput) => invoke('diagrams:create', input),
    createFromTemplate: (templateId: string) => invoke('diagrams:create-from-template', templateId),
    updateScene: (input: UpdateDiagramSceneInput) => invoke('diagrams:update-scene', input),
    rename: (id: string, title: string) => invoke('diagrams:rename', id, title),
    archive: (id: string) => invoke('diagrams:archive', id),
    unarchive: (id: string) => invoke('diagrams:unarchive', id),
    delete: (id: string) => invoke('diagrams:delete', id),
    link: (input: DiagramLink) => invoke('diagrams:link', input),
    unlink: (input: DiagramLink) => invoke('diagrams:unlink', input),
    listVersions: (diagramId: string) => invoke('diagrams:list-versions', diagramId),
    getVersion: (diagramId: string, version: number) =>
      invoke('diagrams:get-version', diagramId, version),
    restoreVersion: (diagramId: string, version: number, author?: DiagramAuthor) =>
      invoke('diagrams:restore-version', diagramId, version, author),
    setThumbnail: (id: string, dataUrl: string) => invoke('diagrams:set-thumbnail', id, dataUrl),
    move: (id: string, folderId: string | null) => invoke('diagrams:move', id, folderId),
    foldersList: () => invoke('diagrams:folders-list'),
    folderCreate: (input: CreateDiagramFolderInput) => invoke('diagrams:folder-create', input),
    folderUpdate: (id: string, input: UpdateDiagramFolderInput) =>
      invoke('diagrams:folder-update', id, input),
    folderDelete: (id: string) => invoke('diagrams:folder-delete', id),
    onUpdated: (handler) => subscribe<unknown>('diagram:updated', handler),
    onFoldersUpdated: (handler) => subscribe<unknown>('diagram:folders-updated', handler),
    onDeleted: (handler) => subscribe<unknown>('diagram:deleted', handler),
    onLinksUpdated: (handler) => subscribe<unknown>('diagramLinks:updated', handler),
    library: {
      get: () => invoke('diagrams:library-get'),
      replace: (items: DiagramLibraryItem[]) => invoke('diagrams:library-replace', items),
      remove: (id: string) => invoke('diagrams:library-remove', id),
      installUrl: (url: string) => invoke('diagrams:library-install-url', url),
      catalog: () => invoke('diagrams:library-catalog'),
      installCatalog: (catalogId: string) =>
        invoke('diagrams:library-install-catalog', catalogId),
      removeCatalog: (catalogId: string) => invoke('diagrams:library-remove-catalog', catalogId),
      onUpdated: (handler) => subscribe<unknown>('diagramLibrary:updated', handler),
    },
  },
  notifications: {
    onEvent: (handler) => subscribe<NotificationEvent>('notify:event', handler),
    onOpenSession: (handler) => subscribe<string>('notify:open-session', handler),
  },
  mcp: {
    status: () => invoke('mcp:status'),
    listServers: () => invoke('cc:mcp:list'),
    addServer: (input: McpAddInput) => invoke('cc:mcp:add', input),
    removeServer: (input: McpRemoveInput) => invoke('cc:mcp:remove', input),
  },
  sync: {
    status: () => invoke('sync:status'),
    configure: (input: SyncConfigureInput) => invoke('sync:configure', input),
    setProjectsRoot: (input: SyncSetProjectsRootInput) => invoke('sync:set-projects-root', input),
    now: () => invoke('sync:now'),
    exportForce: () => invoke('sync:export-force'),
    importForce: () => invoke('sync:import-force'),
    resolveConflict: (input: SyncResolveConflictInput) => invoke('sync:resolve-conflict', input),
    backupExport: () => invoke('sync:backup-export'),
    backupImport: () => invoke('sync:backup-import'),
  },
  // Design Studio. Canais `design:<entidade>-<acao>`; broadcasts `design:<entidade>-<evento>`.
  design: {
    documentsList: (filter?: DesignListFilter) => invoke('design:documents-list', filter),
    documentGet: (id: string) => invoke('design:document-get', id),
    documentCreate: (input: CreateDesignDocumentInput) => invoke('design:document-create', input),
    documentUpdate: (input: UpdateDesignDocumentInput) => invoke('design:document-update', input),
    documentArchive: (id: string) => invoke('design:document-archive', id),
    documentUnarchive: (id: string) => invoke('design:document-unarchive', id),
    documentDelete: (id: string) => invoke('design:document-delete', id),
    pageCreate: (input: CreateDesignPageInput) => invoke('design:page-create', input),
    pageUpdate: (input: UpdateDesignPageInput) => invoke('design:page-update', input),
    pageDelete: (id: string) => invoke('design:page-delete', id),
    artboardCreate: (input: CreateDesignArtboardInput) => invoke('design:artboard-create', input),
    artboardDuplicate: (input: DuplicateDesignArtboardInput) =>
      invoke('design:artboard-duplicate', input),
    artboardDelete: (id: string) => invoke('design:artboard-delete', id),
    artboardApplyOps: (input: ApplyDesignOpsInput) => invoke('design:artboard-apply-ops', input),
    versionsList: (artboardId: string) => invoke('design:versions-list', artboardId),
    versionGet: (artboardId: string, version: number) =>
      invoke('design:version-get', artboardId, version),
    versionRestore: (artboardId: string, version: number) =>
      invoke('design:version-restore', artboardId, version),
    assetUpload: (input: DesignAssetUploadInput) => invoke('design:asset-upload', input),
    assetList: (docId: string | null) => invoke('design:asset-list', docId),
    assetDelete: (id: string) => invoke('design:asset-delete', id),
    link: (input: DesignLink) => invoke('design:link', input),
    unlink: (input: DesignLink) => invoke('design:unlink', input),
    selectionSet: (input: DesignSelection) => invoke('design:selection-set', input),
    activeDocSet: (docId: string | null) => invoke('design:active-doc-set', docId),
    liveState: (docId?: string) => invoke('design:live-state', docId),
    export: (input: DesignExportInput) => invoke('design:export', input),
    pdfExport: (input: DesignPdfInput) => invoke('design:pdf-export', input),
    pngBatchExport: (input: DesignPngBatchInput) => invoke('design:png-batch', input),
    askSession: (input: DesignAskInput) => invoke('design:ask-session', input),
    foldersList: () => invoke('design:folders-list'),
    folderCreate: (input: CreateDesignFolderInput) => invoke('design:folder-create', input),
    folderUpdate: (id: string, input: UpdateDesignFolderInput) =>
      invoke('design:folder-update', id, input),
    folderDelete: (id: string) => invoke('design:folder-delete', id),
    documentMove: (docId: string, folderId: string | null) =>
      invoke('design:document-move', docId, folderId),
    thumbnailsBackfill: () => invoke('design:thumbnails-backfill'),
    onDocumentUpdated: (handler) => subscribe<unknown>('design:document-updated', handler),
    onDocumentDeleted: (handler) => subscribe<unknown>('design:document-deleted', handler),
    onArtboardUpdated: (handler) => subscribe<unknown>('design:artboard-updated', handler),
    onArtboardDeleted: (handler) => subscribe<unknown>('design:artboard-deleted', handler),
    onAgentActivity: (handler) => subscribe<unknown>('design:agent-activity', handler),
    onLinksUpdated: (handler) => subscribe<unknown>('design:links-updated', handler),
    onAssetsUpdated: (handler) => subscribe<unknown>('design:assets-updated', handler),
    onFoldersUpdated: (handler) => subscribe<unknown>('design:folders-updated', handler),
    onThumbnailUpdated: (handler) => subscribe<unknown>('design:thumbnail-updated', handler),
  },
  perf: {
    enabled: process.env.CM_PERF === '1',
    report: (summary) => ipcRenderer.send('perf:renderer', summary),
    // Sem CM_PERF o main não registra o handler e o invoke rejeitaria.
    drain: (phase) =>
      process.env.CM_PERF === '1' ? invoke('perf:drain', phase) : Promise.resolve(),
  },
  window: {
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggle-maximize'),
    close: () => invoke('window:close'),
    isMaximized: () => invoke('window:is-maximized'),
    onMaximizeChange: (handler) => subscribe<boolean>('window:maximize-changed', handler),
  },
}

contextBridge.exposeInMainWorld('api', api)
