import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { cx } from '@/features/brand/cx'
import { focusableIn } from './focusable'
import { LayerProvider, useCreateLayer } from './layer'
import { Surface } from './Surface'

export type SheetSize = 'sm' | 'md' | 'lg'

export interface SheetProps {
  open: boolean
  onClose: () => void
  title?: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  size?: SheetSize
}

const WIDTH: Record<SheetSize, string> = {
  sm: 'max-w-[400px]',
  md: 'max-w-[520px]',
  lg: 'max-w-[720px]',
}

export function Sheet(props: SheetProps) {
  if (!props.open) return null
  return createPortal(<SheetLayer {...props} />, document.body)
}

// Prende Tab/Shift+Tab no painel. Foco fora do painel (ex.: popover portalizado
// aberto de dentro do sheet) segue o fluxo normal. Tab já consumido (Popover na
// borda devolvendo o foco ao trigger) não é reprocessado.
function trapTab(e: ReactKeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'Tab' || e.defaultPrevented) return
  const panel = e.currentTarget
  const items = focusableIn(panel)
  const active = document.activeElement
  if (items.length === 0) {
    e.preventDefault()
    panel.focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  if (e.shiftKey && (active === first || active === panel)) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}

function SheetLayer({ onClose, title, description, children, footer, size = 'md' }: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const layer = useCreateLayer(panelRef, true)
  const titleId = useId()
  const descriptionId = useId()
  // Lido no render, antes do commit: um autoFocus dos filhos roda antes de
  // qualquer effect e apagaria a referência de quem tinha o foco.
  const [restoreTarget] = useState(() => document.activeElement)

  useEffect(() => {
    const panel = panelRef.current
    if (panel && !panel.contains(document.activeElement)) {
      ;(focusableIn(panel)[0] ?? panel).focus()
    }
    return () => {
      if (restoreTarget instanceof HTMLElement && restoreTarget.isConnected) restoreTarget.focus()
    }
  }, [restoreTarget])

  // Esc no overlay, não na window: o foco fica preso no painel, então o evento passa
  // por aqui antes do listener de window do Dialog/galeria, e o preventDefault faz
  // só a camada de cima fechar. Quem consumiu o Esc antes (Popover) tem precedência.
  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    onClose()
  }

  const hasHeader = Boolean(title || description)

  return (
    <LayerProvider layer={layer}>
      <div
        // Atalhos globais (fila de atenção) cedem a vez enquanto o overlay existe.
        data-modal-overlay
        // z-[1000]: acima das camadas do dockview, como o Dialog.
        className="fixed inset-0 z-[1000] flex items-start justify-center bg-scrim px-g4 pt-g16 animate-fade-in"
        onKeyDown={onKeyDown}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose()
        }}
      >
        <Surface
          ref={panelRef}
          material="floating"
          radius="sheet"
          elevation={3}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          aria-describedby={description ? descriptionId : undefined}
          tabIndex={-1}
          onKeyDown={trapTab}
          className={cx(
            'flex max-h-[calc(100vh_-_2_*_var(--spacing-g16))] w-full flex-col overflow-hidden outline-none animate-sheet-in',
            WIDTH[size],
          )}
        >
          {hasHeader && (
            <div className="shrink-0 px-g6 pt-g6">
              {title && (
                <h2 id={titleId} className="text-headline text-text">
                  {title}
                </h2>
              )}
              {description && (
                <p id={descriptionId} className="mt-g1 text-ui text-text-dim">
                  {description}
                </p>
              )}
            </div>
          )}
          <div
            className={cx(
              'min-h-0 flex-1 overflow-y-auto px-g6',
              hasHeader ? 'pt-g4' : 'pt-g6',
              footer ? 'pb-g4' : 'pb-g6',
            )}
          >
            {children}
          </div>
          {footer && (
            <div className="flex shrink-0 justify-end gap-g2 border-t border-hairline px-g6 py-g4">
              {footer}
            </div>
          )}
        </Surface>
      </div>
    </LayerProvider>
  )
}
