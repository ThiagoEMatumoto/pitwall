import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { applyThemePref, getCurrentThemeTokens, loadAndApplyTheme } from '@/app/useTheme'
import { Button, IconButton, useLayerPortal } from '@/components/ui/primitives'
import { PRESETS, type ThemeTokens } from '@/lib/themes'
import { ColorSection } from './ColorSection'
import { LegacySection } from './LegacySection'
import { MaterialsSection } from './MaterialsSection'
import { MotionSection } from './MotionSection'
import { PrimitivesSection } from './PrimitivesSection'
import { ElevationSection, RadiusSection, SpacingSection } from './ScaleSections'
import { TypographySection } from './TypographySection'

interface Props {
  onClose: () => void
}

// A pref pode ter accent customizado; o bg identifica o preset.
function presetIdOf(tokens: ThemeTokens): string | undefined {
  return PRESETS.find((p) => p.tokens.bg === tokens.bg)?.id
}

// Galeria interna de tokens e primitivos (Command Palette → "Design system").
// Default export para o React.lazy da palette: fica fora do chunk principal.
export default function DesignGallery({ onClose }: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  // Aberto de dentro de um Popover/Sheet, o overlay portalizado conta como dentro deles.
  useLayerPortal(rootRef)
  const [presetId, setPresetId] = useState(() => presetIdOf(getCurrentThemeTokens()))
  const previewed = useRef(false)
  // Lido no render, como no Sheet: um autoFocus dos filhos rodaria antes do effect.
  const [restoreTarget] = useState(() => document.activeElement)

  useEffect(() => {
    rootRef.current?.focus()
    return () => {
      if (restoreTarget instanceof HTMLElement && restoreTarget.isConnected) restoreTarget.focus()
    }
  }, [restoreTarget])

  // O seletor de tema é só preview (não salva). Ao desmontar, por qualquer saída
  // (X, Esc, palette reaberta), volta a pref salva.
  useEffect(
    () => () => {
      if (previewed.current) void loadAndApplyTheme()
    },
    [],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // Sheet e Popover consomem o próprio Esc (defaultPrevented acima); este guarda
      // cobre overlays que escutam na window sem consumir, como o Dialog legado.
      const overlays = document.querySelectorAll('[data-modal-overlay]')
      if (overlays[overlays.length - 1] !== rootRef.current) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  function preview(id: string) {
    previewed.current = true
    setPresetId(id)
    applyThemePref({ presetId: id })
  }

  return createPortal(
    <div
      ref={rootRef}
      data-modal-overlay
      role="dialog"
      aria-modal="true"
      aria-labelledby="design-gallery-title"
      tabIndex={-1}
      // z-[1000]: acima das camadas do dockview, como Dialog e Sheet.
      className="material-base fixed inset-0 z-[1000] overflow-y-auto outline-none"
    >
      <header className="material-floating sticky top-0 z-10 flex items-center gap-g4 px-g8 py-g3">
        <div className="min-w-0 flex-1">
          <h1 id="design-gallery-title" className="text-headline text-text">
            Design system
          </h1>
          <p className="truncate text-caption text-text-dim">
            Tokens de src/styles/tokens.css e primitivos. O tema aqui é só preview: ao fechar, volta
            o tema salvo.
          </p>
        </div>
        <div role="group" aria-label="Tema" className="flex items-center gap-g1">
          {PRESETS.map((p) => (
            <Button
              key={p.id}
              size="sm"
              variant={p.id === presetId ? 'primary' : 'ghost'}
              aria-pressed={p.id === presetId}
              onClick={() => preview(p.id)}
            >
              {p.label}
            </Button>
          ))}
        </div>
        <IconButton label="Fechar galeria" icon={<X />} onClick={onClose} />
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-g16 px-g8 py-g10">
        <TypographySection />
        <ColorSection />
        <SpacingSection />
        <RadiusSection />
        <ElevationSection />
        <MaterialsSection />
        <MotionSection />
        <PrimitivesSection />
        <LegacySection />
      </main>
    </div>,
    document.body,
  )
}
