import { useEffect, useState } from 'react'
import { showToast } from '@/features/notifications/toast-store'
import { prefsApi, sessionsApi } from '@/lib/ipc'
import type { PaneMode } from '@/store/appStore'
import type { CodexModel } from '../../../shared/codex-native'

interface CodexDefaults {
  paneMode: PaneMode
  model?: string
  effort?: string
}

export function useCodexSpawnOptions(open: boolean, active: boolean, repoId: string) {
  const key = `codex.defaults.${repoId}`
  const [choices, setChoices] = useState<CodexDefaults | null>(null)
  const [save, setSave] = useState(false)
  const [models, setModels] = useState<CodexModel[] | null>(null)
  const [attempt, setAttempt] = useState(0)
  const paneMode = choices?.paneMode ?? 'terminal'
  const native = paneMode === 'chat'

  useEffect(() => {
    setChoices(null)
    setSave(false)
    if (!open) return
    let cancelled = false
    void prefsApi
      .get<CodexDefaults>(key)
      .then((value) => {
        // A manual selection takes precedence over a late preference read.
        if (!cancelled && (value?.paneMode === 'chat' || value?.paneMode === 'terminal')) {
          setChoices((current) => current ?? value)
        }
      })
      .catch(() => {
        if (!cancelled) showToast({ title: 'Não foi possível ler os padrões do Codex.' })
      })
    return () => {
      cancelled = true
    }
  }, [open, key])

  useEffect(() => {
    setModels(null)
    if (!open || !active) return
    let cancelled = false
    void sessionsApi
      .codexModels()
      .then((list) => {
        if (!cancelled) setModels(list)
      })
      .catch(() => {
        if (!cancelled) setModels([])
      })
    return () => {
      cancelled = true
    }
  }, [open, active, attempt])

  // Only send values supported by the current CLI, including saved preferences.
  const model = models?.find((item) => item.id === choices?.model)
  // The catalog default can differ from the user's configured effort.
  const effort = model?.efforts.find((item) => item === choices?.effort)

  function saveDefaults() {
    if (!save) return
    const value: CodexDefaults = model ? { paneMode, model: model.id, effort } : { paneMode }
    void prefsApi.set(key, value).catch(() => {
      showToast({ title: 'Não foi possível salvar os padrões do Codex.' })
    })
  }

  return {
    paneMode,
    native,
    models,
    model,
    effort,
    save,
    setSave,
    saveDefaults,
    ready: !native || !!models?.length,
    retry: () => setAttempt((count) => count + 1),
    setMode: (mode: PaneMode) => setChoices({ ...choices, paneMode: mode }),
    setModel: (id: string) => setChoices({ paneMode, model: id }),
    setEffort: (value: string) => setChoices({ paneMode, model: model?.id, effort: value }),
  }
}

type Options = ReturnType<typeof useCodexSpawnOptions>

const modes = [
  { value: 'terminal', label: 'Terminal' },
  { value: 'chat', label: 'Chat nativo' },
] as const

export function CodexModePicker({ options }: { options: Options }) {
  return (
    <div>
      <span className="mb-g1 block text-caption text-text-dim">Abrir em</span>
      <div
        role="group"
        aria-label="Abrir em"
        className="inline-flex overflow-hidden rounded-control border border-border"
      >
        {modes.map(({ value, label }) => {
          const selected = options.paneMode === value
          return (
            <button
              key={value}
              type="button"
              data-testid={`spawn-codex-${value}`}
              aria-pressed={selected}
              onClick={() => options.setMode(value)}
              className={`px-g3 py-g1 text-caption transition ${
                selected
                  ? 'bg-surface-2 text-accent'
                  : 'text-text-dim hover:bg-surface hover:text-text'
              }`}
            >
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

const effortLabels: Record<string, string> = {
  none: 'Nenhum',
  minimal: 'Mínimo',
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  xhigh: 'Muito alto',
  max: 'Máximo',
  ultra: 'Ultra',
  persistent: 'Persistente',
}

const selectClass =
  'mt-g1 block w-full rounded-control border border-border bg-bg px-g2 py-g2 text-label text-text outline-none focus:border-accent disabled:text-text-dim'

export function CodexModelPicker({ options }: { options: Options }) {
  const { models, model, effort } = options
  if (!models) {
    return (
      <p role="status" className="text-caption text-text-dim">
        Consultando modelos do Codex…
        {!options.native && ' Se abrir agora, o Terminal usará os padrões da CLI.'}
      </p>
    )
  }
  if (!models.length) {
    return (
      <div role="alert" className="text-caption text-text-dim">
        Modelos indisponíveis. O Terminal pode abrir com os padrões da CLI.{' '}
        <button type="button" onClick={options.retry} className="text-accent hover:underline">
          Tentar novamente
        </button>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-[3fr_2fr] gap-g3">
      <label className="min-w-0 text-caption text-text-dim">
        Modelo
        <select
          data-testid="spawn-codex-model"
          className={selectClass}
          value={model?.id ?? ''}
          onChange={(e) => options.setModel(e.target.value)}
        >
          <option value="">Padrão do Codex</option>
          {models.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="min-w-0 text-caption text-text-dim">
        Esforço
        <select
          data-testid="spawn-codex-effort"
          className={selectClass}
          value={effort ?? ''}
          disabled={!model?.efforts.length}
          onChange={(e) => options.setEffort(e.target.value)}
        >
          <option value="">Padrão</option>
          {model?.efforts.map((level) => (
            <option key={level} value={level}>
              {effortLabels[level] ?? level}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
