import { Check, Palette } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import type { TuiThemeOption } from '../tui-picker-parser'

interface Props {
  options: TuiThemeOption[]
  highlightIndex: number
  preview?: string
  syntaxTheme?: string
  previewOn: boolean
  onSelect?: (optionIndex: number) => void
  onTogglePreview?: () => void
  onApply?: () => void
  onCancel?: () => void
  sent?: boolean
}

// Picker de /theme: mesmo padrão de navegação por seta do /model. Ctrl+T
// alterna o preview de sintaxe (botão dedicado — validado ao vivo).
export function ThemePickerCard({
  options,
  highlightIndex,
  preview,
  syntaxTheme,
  previewOn,
  onSelect,
  onTogglePreview,
  onApply,
  onCancel,
  sent,
}: Props) {
  const clickable = !sent
  return (
    <div className="rounded-control border border-[var(--color-accent)]/40 bg-[var(--color-surface)]/60 text-ui">
      <div className="flex items-center gap-g1 border-b border-[var(--color-border)] px-g3 py-g2">
        <Icon as={Palette} size={14} className="shrink-0 text-[var(--color-accent)]" />
        <span className="font-medium text-[var(--color-text)]">Selecionar tema</span>
      </div>
      <div className="flex flex-col gap-g2 px-g3 py-g2">
        <div className="flex flex-col gap-g1">
          {options.map((opt, oi) => {
            const isHighlighted = oi === highlightIndex
            return (
              <button
                key={oi}
                type="button"
                disabled={!clickable || onSelect == null}
                onClick={() => onSelect?.(opt.index)}
                className={`focus-ring flex w-full items-center gap-g2 rounded-control border px-g2 py-g1 text-left transition disabled:cursor-default ${
                  isHighlighted
                    ? 'border-[var(--color-accent)]/60 bg-[var(--color-accent)]/10'
                    : 'border-[var(--color-border)] hover:border-[var(--color-accent)]/40'
                }`}
              >
                <Icon
                  as={Check}
                  size={13}
                  className={`shrink-0 ${opt.current ? 'text-[var(--color-accent)]' : 'text-transparent'}`}
                />
                <span className="font-medium text-[var(--color-text)]/90">{opt.label}</span>
              </button>
            )
          })}
        </div>
        {preview && (
          <pre className="max-h-g40 overflow-auto rounded-control border border-[var(--color-border)] bg-[var(--color-bg)]/60 px-g2 py-g1 font-mono text-caption leading-relaxed text-[var(--color-text)]/90">
            {preview}
          </pre>
        )}
        <div className="flex items-center gap-g2">
          <button
            type="button"
            disabled={!clickable || onTogglePreview == null}
            onClick={() => onTogglePreview?.()}
            className="rounded-control border border-[var(--color-border)] px-g2 py-g1 text-caption transition hover:border-[var(--color-accent)]/40 disabled:opacity-40 focus-ring"
          >
            {previewOn ? 'Desativar preview (ctrl+t)' : 'Ativar preview (ctrl+t)'}
          </button>
          {syntaxTheme && (
            <span className="text-caption text-[var(--color-text-dim)]">{syntaxTheme}</span>
          )}
        </div>
        <div className="flex gap-g2">
          <button
            type="button"
            disabled={!clickable || onApply == null}
            onClick={() => onApply?.()}
            className="rounded-control border border-[var(--color-accent)]/60 bg-[var(--color-accent)]/10 px-g2 py-g1 text-caption font-medium transition hover:bg-[var(--color-accent)]/25 disabled:opacity-40 focus-ring"
          >
            Aplicar
          </button>
          <button
            type="button"
            disabled={!clickable || onCancel == null}
            onClick={() => onCancel?.()}
            className="rounded-control border border-[var(--color-border)] px-g2 py-g1 text-caption font-medium transition hover:border-[var(--color-danger)]/40 disabled:opacity-40 focus-ring"
          >
            Cancelar
          </button>
        </div>
        <div className="text-caption text-[var(--color-text-dim)]">
          {sent ? 'Enviado…' : 'Clique num tema pra destacar e aplique.'}
        </div>
      </div>
    </div>
  )
}
