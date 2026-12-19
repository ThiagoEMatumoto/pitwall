import { useState } from 'react'
import { DIAGRAM_TEMPLATES, type DiagramTemplate } from '../../../shared/diagram-templates'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/primitives/Sheet'
import { KIND_LABEL } from './diagram-labels'

interface Props {
  open: boolean
  onClose: () => void
  onPick: (templateId: string) => Promise<void>
}

export function TemplatePickerDialog({ open, onClose, onPick }: Props) {
  const [creating, setCreating] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const pick = async (template: DiagramTemplate) => {
    setCreating(template.id)
    setError(null)
    try {
      await onPick(template.id)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(null)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Novo a partir de modelo" size="lg">
      <p className="mb-g4 text-ui text-[var(--color-text-dim)]">
        Um ponto de partida já organizado em camadas. Depois é só renomear e ajustar no canvas — ou
        pedir ao Claude para adaptar ao seu sistema.
      </p>
      {error && (
        <p role="alert" className="mb-g3 text-ui text-[var(--color-danger)]">
          Não deu para criar o diagrama: {error}
        </p>
      )}
      <ul className="divide-y divide-[var(--color-border)] rounded-card border border-[var(--color-border)]">
        {DIAGRAM_TEMPLATES.map((template) => (
          <li
            key={template.id}
            className="flex items-center gap-g3 px-g3 py-[10px]"
            data-testid={`template-${template.id}`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-g2 text-ui font-medium text-[var(--color-text)]">
                {template.name}
                <span className="rounded-full bg-[var(--color-surface-2)] px-[6px] py-px text-caption font-normal text-[var(--color-text-dim)]">
                  {KIND_LABEL[template.kind]}
                </span>
              </div>
              <div className="text-label text-[var(--color-text-dim)]">{template.description}</div>
            </div>
            <Button
              variant="ghost"
              className="shrink-0 px-g3 py-g1 text-label"
              loading={creating === template.id}
              disabled={creating !== null}
              onClick={() => void pick(template)}
              aria-label={`Usar modelo ${template.name}`}
            >
              Usar
            </Button>
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
