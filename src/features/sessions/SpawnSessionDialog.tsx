import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Dialog } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import { Input } from '@/components/ui/Input'
import { Button } from '@/components/ui/Button'
import { featuresApi } from '@/lib/ipc'
import { MotherSessionPicker } from '@/features/handoffs/MotherSessionPicker'
import { FeaturePicker } from '@/features/features/FeaturePicker'
import { suggestFeatures } from '@/features/features/fuzzy'
import { STATUS_META } from '@/features/features/status'
import {
  clearRepoSessionDefaults,
  loadRepoSessionDefaults,
  saveRepoSessionDefaults,
  useSessionPrefsStore,
  type RepoSessionDefaults,
} from '@/lib/session-prefs-store'
import type { OpenSessionOptions, PaneMode } from '@/store/appStore'
import { CodexModePicker, CodexModelPicker, useCodexSpawnOptions } from './CodexSpawnOptions'
import { PERMISSION_OPTIONS } from './permission-modes'
import { MODEL_OPTIONS, EFFORT_OPTIONS, ADVISOR_OPTIONS } from './spawn-options'
import { WORK_MODE_PRESETS } from './work-mode-presets'
import { PROVIDER_LABELS } from '../../../shared/agent-providers'
import type {
  AdvisorModel,
  AgentProviderId,
  EffortLevel,
  FeatureWithStats,
  PermissionMode,
  Repo,
} from '../../../shared/types/ipc'

const PROVIDER_OPTIONS: { value: AgentProviderId; label: string }[] = [
  { value: 'claude', label: PROVIDER_LABELS.claude },
  { value: 'codex', label: PROVIDER_LABELS.codex },
]

// O Codex não tem --permission-mode: o main traduz para sandbox. Só os dois
// modos que mudam alguma coisa lá (plan → read-only; o resto → workspace-write).
const CODEX_PERMISSION_OPTIONS: { value: PermissionMode; label: string }[] = [
  { value: 'default', label: 'Edita o workspace' },
  { value: 'plan', label: 'Somente leitura' },
]

const PANE_MODE_OPTIONS = [
  { value: 'terminal', label: 'Terminal' },
  { value: 'chat', label: 'Chat' },
] as const satisfies readonly { value: PaneMode; label: string }[]

interface Props {
  open: boolean
  onClose: () => void
  repo: Repo
  onConfirm: (options: OpenSessionOptions) => void
  // Saída ALTERNATIVA: abrir como sessão-filha de handoff em vez de aba. A
  // presença do callback é o que habilita a opção no diálogo — caller que não
  // sabe criar filha simplesmente não a oferece.
  onConfirmChild?: (input: {
    task: string
    motherSessionId: string
    featureId: string | undefined
    permission: PermissionMode
  }) => void
  // Feature já decidida pelo caller (ex.: "Trabalhar nesta feature" no dossiê).
  // Sem ela o diálogo abre em "sem vínculo", como sempre.
  initialFeatureId?: string
}

export function SpawnSessionDialog({
  open,
  onClose,
  repo,
  onConfirm,
  onConfirmChild,
  initialFeatureId,
}: Props) {
  const [provider, setProvider] = useState<AgentProviderId>('claude')
  const isCodex = provider === 'codex'
  const [name, setName] = useState('')
  const [objective, setObjective] = useState('')
  const [features, setFeatures] = useState<FeatureWithStats[]>([])
  const [featurePickerOpen, setFeaturePickerOpen] = useState(false)
  // Vínculo explícito (a): selecionado no dropdown. '' = nenhum.
  const [selectedFeature, setSelectedFeature] = useState<string>('')
  // Modelo inicial. '' = default do claude (não passa --model).
  const [model, setModel] = useState<string>('')
  // Effort inicial. '' = default do claude (não passa --effort).
  const [effort, setEffort] = useState<'' | EffortLevel>('')
  // Modo de permissão inicial. 'default' = pergunta tudo (padrão da CLI).
  const [permission, setPermission] = useState<PermissionMode>('default')
  // Advisor tool inicial. '' = desligado (não passa --advisor).
  const [advisorModel, setAdvisorModel] = useState<'' | AdvisorModel>('')
  // Display inicial do painel da sessão (terminal cru ou chat renderizado).
  const [paneMode, setPaneMode] = useState<PaneMode>('terminal')
  // Slash command a injetar no boot — só preenchido por um preset (ex. Ultracode).
  const [initialCommand, setInitialCommand] = useState('')
  // Só pra destacar o botão do preset escolhido; ajustes manuais depois não o desmarcam.
  const [selectedPreset, setSelectedPreset] = useState<string>('default')
  // Nasce como filha de handoff (painel lateral) em vez de aba. A tarefa é
  // obrigatória: é dela que sai o escopo do apelido — e o apelido é o endereço do
  // peer, então "sessão filha sem tarefa" não tem como se chamar.
  const [asChild, setAsChild] = useState(false)
  const [childTask, setChildTask] = useState('')
  const [motherSessionId, setMotherSessionId] = useState<string | null>(null)
  // bypassPermissions é destrutivo (pula TODAS as permissões): exige um 2º clique.
  const [confirmingBypass, setConfirmingBypass] = useState(false)
  // Defaults efetivos no open: override do repo (se houver) sobre os globais.
  // Guardados pra "Padrão" (preset) reverter pro mesmo estado do open.
  const [effectiveDefaults, setEffectiveDefaults] = useState<RepoSessionDefaults | null>(null)
  const [hasRepoDefaults, setHasRepoDefaults] = useState(false)
  const [saveAsRepoDefault, setSaveAsRepoDefault] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  // A permissão do Codex é independente dos presets (assíncronos) do Claude.
  const codex = useCodexSpawnOptions(open, isCodex, repo.id)
  const [codexPermission, setCodexPermission] = useState<'default' | 'plan'>('default')
  const [codexAutoReview, setCodexAutoReview] = useState(false)
  const canRequestReview = isCodex && !codex.native && codexPermission === 'default'
  const activePermission = isCodex ? codexPermission : permission
  const childSelected = !isCodex && asChild

  useEffect(() => {
    if (!canRequestReview || !open) setCodexAutoReview(false)
  }, [canRequestReview, open])

  function applyDefaults(d: RepoSessionDefaults) {
    setModel(d.model)
    setEffort(d.effort)
    setPermission(d.permission)
    setAdvisorModel(d.advisor)
    setPaneMode(d.paneMode)
  }

  // Aplica os overrides do preset aos controles — o usuário ainda pode ajustar
  // cada um manualmente depois (mesmo espírito do pré-preenchimento de defaults).
  // Campo ausente no preset = NÃO mexe no controle (contrato documentado em
  // work-mode-presets.ts); só "Padrão" é especial e reverte tudo pros defaults
  // efetivos (override do repo > defaults globais persistidos).
  function applyPreset(id: string) {
    setSelectedPreset(id)
    const preset = WORK_MODE_PRESETS.find((p) => p.id === id)
    if (!preset) return
    if (id === 'default') {
      const { defaultModel, defaultEffort, defaultPermission, defaultAdvisor, defaultPaneMode } =
        useSessionPrefsStore.getState()
      applyDefaults(
        effectiveDefaults ?? {
          model: defaultModel,
          effort: defaultEffort,
          permission: defaultPermission,
          advisor: defaultAdvisor,
          paneMode: defaultPaneMode,
        },
      )
      setInitialCommand('')
      return
    }
    if (preset.model !== undefined) setModel(preset.model)
    if (preset.effort !== undefined) setEffort(preset.effort)
    if (preset.permission !== undefined) setPermission(preset.permission)
    if (preset.advisorModel !== undefined) setAdvisorModel(preset.advisorModel)
    if (preset.initialCommand !== undefined) setInitialCommand(preset.initialCommand)
  }

  useEffect(() => {
    if (!open) return
    setName('')
    setObjective('')
    setSelectedFeature(initialFeatureId ?? '')
    setConfirmingBypass(false)
    setInitialCommand('')
    setSelectedPreset('default')
    setSaveAsRepoDefault(false)
    setAsChild(false)
    setChildTask('')
    setMotherSessionId(null)
    setProvider('claude')
    setCodexPermission('default')
    // Pré-preenche modelo + effort + permissão + advisor: override do repo
    // (app_prefs session.defaults.<repoId>) > defaults globais (Settings).
    void Promise.all([
      useSessionPrefsStore.getState().load(),
      loadRepoSessionDefaults(repo.id),
    ]).then(([, repoDefaults]) => {
      const { defaultModel, defaultEffort, defaultPermission, defaultAdvisor, defaultPaneMode } =
        useSessionPrefsStore.getState()
      const effective = repoDefaults ?? {
        model: defaultModel,
        effort: defaultEffort,
        permission: defaultPermission,
        advisor: defaultAdvisor,
        paneMode: defaultPaneMode,
      }
      setEffectiveDefaults(effective)
      setHasRepoDefaults(repoDefaults !== null)
      applyDefaults(effective)
    })
    // Features ligadas a este repo (linkagem (a) filtrada por repo). Vem com
    // stats porque o picker ordena por atividade REAL (último session record).
    void featuresApi.listWithStats().then((all) => {
      setFeatures(all.filter((f) => f.repos.some((l) => l.repoId === repo.id)))
    })
    setFeaturePickerOpen(false)
    setTimeout(() => nameRef.current?.focus(), 0)
  }, [open, repo.id, initialFeatureId])

  function clearRepoDefaults() {
    void clearRepoSessionDefaults(repo.id).then(() => {
      setHasRepoDefaults(false)
      const { defaultModel, defaultEffort, defaultPermission, defaultAdvisor, defaultPaneMode } =
        useSessionPrefsStore.getState()
      const globals: RepoSessionDefaults = {
        model: defaultModel,
        effort: defaultEffort,
        permission: defaultPermission,
        advisor: defaultAdvisor,
        paneMode: defaultPaneMode,
      }
      setEffectiveDefaults(globals)
      applyDefaults(globals)
    })
  }

  // Fuzzy-match (b): sugestões a partir do objetivo livre, client-side.
  const suggestions = useMemo(() => {
    if (!objective.trim()) return []
    return suggestFeatures(objective, features)
  }, [objective, features])

  // Vínculo efetivo: o explícito vence; senão a melhor sugestão se o usuário
  // aceitou (clicar numa sugestão seta selectedFeature).
  const featureId = selectedFeature || undefined
  const selectedFeatureItem = features.find((f) => f.id === selectedFeature) ?? null

  function pickPermission(v: PermissionMode) {
    if (isCodex) setCodexPermission(v === 'plan' ? 'plan' : 'default')
    else setPermission(v)
    setConfirmingBypass(false)
  }

  function pickProvider(v: AgentProviderId) {
    if (v === provider) return
    setProvider(v)
    setConfirmingBypass(false)
  }

  function confirm() {
    // bypassPermissions pula todas as permissões — pede um 2º clique de confirmação.
    if (!isCodex && permission === 'bypassPermissions' && !confirmingBypass) {
      setConfirmingBypass(true)
      return
    }
    // Filha de handoff: não vira aba (nasce em background, no painel lateral), o
    // nome vem do apelido resolvido no main e modelo/esforço não chegam ao spawn
    // de background.
    if (childSelected && onConfirmChild) {
      const task = childTask.trim()
      if (!task || !motherSessionId) return
      onConfirmChild({ task, motherSessionId, featureId, permission })
      onClose()
      return
    }
    if (isCodex) {
      if (!codex.ready) return
      codex.saveDefaults()
      onConfirm({
        name: name.trim() || undefined,
        featureId,
        permissionMode: activePermission,
        provider: 'codex',
        paneMode: codex.paneMode,
        model: codex.model?.id,
        codexEffort: codex.effort,
        ...(codex.native && { codexNative: true }),
        ...(canRequestReview && codexAutoReview && { codexAutoReview: true }),
      })
      onClose()
      return
    }
    if (saveAsRepoDefault) {
      void saveRepoSessionDefaults(repo.id, {
        model: model as RepoSessionDefaults['model'],
        effort,
        permission,
        advisor: advisorModel,
        paneMode,
      })
    }
    onConfirm({
      name: name.trim() || undefined,
      featureId,
      model: model || undefined,
      effort: effort || undefined,
      permissionMode: permission,
      advisorModel: advisorModel || undefined,
      initialCommand: initialCommand || undefined,
      provider: 'claude',
      paneMode,
    })
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Nova sessão · ${repo.label}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            onClick={confirm}
            disabled={isCodex ? !codex.ready : childSelected && !childTask.trim()}
          >
            {confirmingBypass ? 'Confirmar bypass' : childSelected ? 'Abrir como filha' : 'Abrir'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-g4">
        <div className="flex flex-wrap gap-x-g4 gap-y-g1">
          <div>
            <label className="mb-g1 block text-caption text-text-dim">Agente</label>
            <div
              data-testid="spawn-provider"
              role="group"
              aria-label="Agente"
              className="inline-flex overflow-hidden rounded-control border border-border"
            >
              {PROVIDER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  data-provider={opt.value}
                  aria-pressed={provider === opt.value}
                  onClick={() => pickProvider(opt.value)}
                  className={`px-g3 py-g1 text-caption transition ${
                    provider === opt.value
                      ? 'bg-surface-2 text-accent'
                      : 'text-text-dim hover:bg-surface hover:text-text'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          {isCodex && <CodexModePicker options={codex} />}
          {isCodex && (
            <p className="w-full text-caption text-text-dim">
              {codex.native
                ? 'Envie mensagens, interrompa turnos e revise pedidos de aprovação no Pitwall.'
                : 'Use a CLI do Codex. Se ela pedir, confira a pasta antes de confirmar a confiança.'}
            </p>
          )}
        </div>

        {!isCodex && (
          <div>
            <label className="mb-g1 block text-caption text-text-dim">
              Modo de trabalho
            </label>
            <div className="flex flex-wrap gap-g1">
              {WORK_MODE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset.id)}
                  title={preset.description}
                  className={`rounded-full border px-g3 py-g1 text-caption transition ${
                    selectedPreset === preset.id
                      ? 'border-accent bg-surface-2 text-accent'
                      : 'border-border text-text-dim hover:text-text'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <Input
          ref={nameRef}
          label="Nome da sessão"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="opcional"
          onKeyDown={(e) => {
            if (e.key === 'Enter') confirm()
          }}
        />

        {onConfirmChild && !isCodex && (
          <div className="flex flex-col gap-g3 rounded-control border border-border p-g3">
            <label className="flex cursor-pointer items-center gap-g2 text-caption text-text-dim">
              <input
                type="checkbox"
                data-testid="as-child-toggle"
                checked={asChild}
                onChange={(e) => setAsChild(e.target.checked)}
                className="size-g3 accent-accent"
              />
              Abrir como sessão filha
            </label>
            {asChild && (
              <>
                <div className="w-full">
                  <label className="mb-g1 block text-caption text-text-dim">
                    Tarefa da filha
                  </label>
                  <textarea
                    data-testid="child-task"
                    value={childTask}
                    onChange={(e) => setChildTask(e.target.value)}
                    placeholder="O que ela vai fazer — vira o escopo do apelido"
                    rows={2}
                    className="w-full resize-y rounded-control border border-border bg-bg px-g3 py-g2 text-label outline-none focus:border-accent"
                  />
                </div>
                <MotherSessionPicker value={motherSessionId} onChange={setMotherSessionId} />
                <div className="text-caption text-text-dim">
                  A filha não abre aba: nasce no painel lateral, com apelido gerado a partir da
                  tarefa. O nome acima é ignorado.
                </div>
              </>
            )}
          </div>
        )}

        {isCodex && <CodexModelPicker options={codex} />}

        {!isCodex && (
          <div className="flex flex-wrap gap-g4">
            <div>
              <label className="mb-g1 block text-caption text-text-dim">Modelo</label>
              <div className="inline-flex overflow-hidden rounded-control border border-border">
                {MODEL_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setModel(opt.value)}
                    className={`px-g3 py-g1 text-caption transition ${
                      model === opt.value
                        ? 'bg-surface-2 text-accent'
                        : 'text-text-dim hover:bg-surface hover:text-text'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-g1 block text-caption text-text-dim">Esforço</label>
              <div className="inline-flex overflow-hidden rounded-control border border-border">
                {EFFORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setEffort(opt.value)}
                    className={`px-g3 py-g1 text-caption transition ${
                      effort === opt.value
                        ? 'bg-surface-2 text-accent'
                        : 'text-text-dim hover:bg-surface hover:text-text'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-g1 block text-caption text-text-dim">Advisor</label>
              <div className="inline-flex overflow-hidden rounded-control border border-border">
                {ADVISOR_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setAdvisorModel(opt.value)}
                    className={`px-g3 py-g1 text-caption transition ${
                      advisorModel === opt.value
                        ? 'bg-surface-2 text-accent'
                        : 'text-text-dim hover:bg-surface hover:text-text'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {advisorModel && (
                <div className="mt-g1 text-caption text-text-dim">
                  Experimental — só Anthropic API direta.
                </div>
              )}
            </div>

            <div>
              <label className="mb-g1 block text-caption text-text-dim">Abrir em</label>
              <div className="inline-flex overflow-hidden rounded-control border border-border">
                {PANE_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setPaneMode(opt.value)}
                    className={`px-g3 py-g1 text-caption transition ${
                      paneMode === opt.value
                        ? 'bg-surface-2 text-accent'
                        : 'text-text-dim hover:bg-surface hover:text-text'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div>
          <label className="mb-g1 block text-caption text-text-dim">Permissão</label>
          <div className="inline-flex max-w-full flex-wrap overflow-hidden rounded-control border border-border">
            {(isCodex ? CODEX_PERMISSION_OPTIONS : PERMISSION_OPTIONS).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={activePermission === opt.value}
                onClick={() => pickPermission(opt.value)}
                className={`shrink-0 px-g3 py-g1 text-caption transition ${
                  activePermission === opt.value
                    ? 'bg-surface-2 text-accent'
                    : 'text-text-dim hover:bg-surface hover:text-text'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {canRequestReview && (
            <label className="mt-g2 flex cursor-pointer items-start gap-g2 text-caption">
              <input
                type="checkbox"
                data-testid="spawn-codex-auto-review"
                checked={codexAutoReview}
                onChange={(e) => setCodexAutoReview(e.target.checked)}
                className="mt-g0h size-g3 shrink-0 accent-accent"
              />
              <span>
                Pedir revisão automática ao Codex nesta sessão
                <span className="block text-text-dim">
                  Se disponível, o Codex poderá aprovar ou negar ações sem perguntar. Sem essa
                  opção, vale a configuração da CLI.
                </span>
              </span>
            </label>
          )}
          {!isCodex && permission === 'bypassPermissions' && (
            <div className="mt-g1 text-caption text-danger">
              Bypass pula TODAS as permissões — o Claude executa qualquer ação sem perguntar. Clique
              em "Confirmar bypass" para prosseguir.
            </div>
          )}
        </div>

        {isCodex ? (
          <label className="flex cursor-pointer items-center gap-g2 text-caption text-text-dim">
            <input
              type="checkbox"
              data-testid="spawn-codex-defaults"
              checked={codex.save}
              onChange={(e) => codex.setSave(e.target.checked)}
              className="size-g3 accent-accent"
            />
            {codex.native || codex.models?.length
              ? 'Salvar modo, modelo e esforço do Codex para este repo'
              : 'Usar o Terminal com os padrões da CLI neste repo'}
          </label>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-g2">
            <label className="flex cursor-pointer items-center gap-g2 text-caption text-text-dim">
              <input
                type="checkbox"
                checked={saveAsRepoDefault}
                onChange={(e) => setSaveAsRepoDefault(e.target.checked)}
                className="size-g3 accent-accent"
              />
              Salvar como padrão deste repo (modelo/esforço/permissão/advisor/painel)
            </label>
            {hasRepoDefaults && (
              <button
                type="button"
                onClick={clearRepoDefaults}
                className="text-caption text-text-dim underline decoration-dotted hover:text-text"
                title="Remove o override deste repo e volta aos defaults globais"
              >
                Padrões deste repo aplicados — limpar
              </button>
            )}
          </div>
        )}

        <div className="w-full">
          <label className="mb-g1 block text-caption text-text-dim">
            Feature (opcional)
          </label>
          <div className="relative w-full">
            <button
              type="button"
              data-testid="spawn-feature-select"
              data-feature-id={selectedFeature}
              onClick={() => setFeaturePickerOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-g2 rounded-control border border-border bg-bg px-g3 py-g2 text-left text-label outline-none focus:border-accent"
            >
              <span className={selectedFeatureItem ? '' : 'text-text-dim'}>
                {selectedFeatureItem
                  ? `${selectedFeatureItem.title} (${STATUS_META[selectedFeatureItem.status].label})`
                  : '— sem vínculo —'}
              </span>
              <Icon as={ChevronDown} size={14} className="shrink-0 text-text-dim" />
            </button>
            {featurePickerOpen && (
              <FeaturePicker
                features={features}
                value={selectedFeature || null}
                onPick={(id) => {
                  setSelectedFeature(id ?? '')
                  setFeaturePickerOpen(false)
                }}
                onClose={() => setFeaturePickerOpen(false)}
                repoId={repo.id}
                allowNone
                testId="spawn-feature-picker"
              />
            )}
          </div>
        </div>

        <div className="w-full">
          <label className="mb-g1 block text-caption text-text-dim">
            Objetivo da sessão
          </label>
          <textarea
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="Descreva o que vai fazer — sugerimos uma feature relacionada"
            rows={2}
            className="w-full resize-y rounded-control border border-border bg-bg px-g3 py-g2 text-label outline-none focus:border-accent"
          />
          {suggestions.length > 0 && (
            <div className="mt-g2">
              <div className="mb-g1 text-caption text-text-dim">
                Features relacionadas:
              </div>
              <div className="flex flex-wrap gap-g1">
                {suggestions.map(({ feature }) => {
                  const on = selectedFeature === feature.id
                  const meta = STATUS_META[feature.status]
                  return (
                    <button
                      key={feature.id}
                      type="button"
                      onClick={() => setSelectedFeature(on ? '' : feature.id)}
                      className={`inline-flex items-center gap-g1 rounded-full border px-g2 py-g0h text-caption transition ${
                        on
                          ? 'border-accent bg-surface-2 text-text'
                          : 'border-border text-text-dim hover:text-text'
                      }`}
                      title={meta.label}
                    >
                      <span
                        className="size-g1 rounded-full"
                        style={{ background: meta.color }}
                      />
                      {feature.title}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}
