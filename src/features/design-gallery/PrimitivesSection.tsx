import { useRef, useState, type ReactNode } from 'react'
import { Plus, Search, Settings, Trash2 } from 'lucide-react'
import {
  Button,
  IconButton,
  Popover,
  Sheet,
  Surface,
  type ButtonSize,
  type ButtonVariant,
  type Material,
} from '@/components/ui/primitives'
import { GallerySection } from './GallerySection'

const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'destructive']
const SIZES: ButtonSize[] = ['sm', 'md']
const ICON_VARIANTS = ['ghost', 'secondary', 'primary'] as const
const SURFACE_MATERIALS: Material[] = ['base', 'elevated', 'floating']

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] items-center gap-g4">
      <span className="font-mono text-label text-text-dim">{label}</span>
      <div className="flex flex-wrap items-center gap-g3">{children}</div>
    </div>
  )
}

function ButtonMatrix() {
  return (
    <div className="flex flex-col gap-g3">
      {SIZES.map((size) => (
        <Row key={size} label={`Button ${size}`}>
          {VARIANTS.map((variant) => (
            <Button key={variant} variant={variant} size={size}>
              {variant}
            </Button>
          ))}
        </Row>
      ))}
      <Row label="Button estados">
        {VARIANTS.map((variant) => (
          <Button key={variant} variant={variant} disabled>
            {variant} disabled
          </Button>
        ))}
        <Button variant="primary" loading>
          Salvando
        </Button>
        <Button variant="secondary" loading>
          Carregando
        </Button>
      </Row>
      <Row label="IconButton">
        {ICON_VARIANTS.flatMap((variant) =>
          SIZES.map((size) => (
            <IconButton
              key={`${variant}-${size}`}
              variant={variant}
              size={size}
              label={`${variant} ${size}`}
              icon={variant === 'ghost' ? <Settings /> : <Plus />}
            />
          )),
        )}
        <IconButton label="Buscar (disabled)" icon={<Search />} disabled />
      </Row>
    </div>
  )
}

function OverlayDemos() {
  const [sheetOpen, setSheetOpen] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)

  return (
    <Row label="Sheet / Popover">
      <Button onClick={() => setSheetOpen(true)}>Abrir sheet</Button>
      <Button ref={anchorRef} aria-expanded={popoverOpen} onClick={() => setPopoverOpen((o) => !o)}>
        Abrir popover
      </Button>
      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Excluir worktree?"
        description="Exemplo de Sheet: material floating, raio sheet, elevação 3."
        footer={
          <>
            <Button variant="ghost" onClick={() => setSheetOpen(false)}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={() => setSheetOpen(false)}>
              <Trash2 aria-hidden className="size-g4" />
              Excluir
            </Button>
          </>
        }
      >
        <p className="text-body text-text">
          A branch e os arquivos não commitados somem junto. Esc, clique fora ou Cancelar fecham sem
          efeito.
        </p>
      </Sheet>
      <Popover
        open={popoverOpen}
        onOpenChange={setPopoverOpen}
        anchorRef={anchorRef}
        aria-label="Exemplo de popover"
        className="w-64 p-g3"
      >
        <p className="text-headline text-text">Popover</p>
        <p className="mt-g1 text-ui text-text-dim">
          Ancorado ao botão, fecha com Esc ou clique fora.
        </p>
      </Popover>
    </Row>
  )
}

export function PrimitivesSection() {
  return (
    <GallerySection
      id="primitives"
      title="Primitivos"
      description="src/components/ui/primitives: Button, IconButton, Surface, Sheet e Popover."
    >
      <div className="flex flex-col gap-g6">
        <ButtonMatrix />
        <Row label="Surface">
          {SURFACE_MATERIALS.map((material) => (
            <Surface key={material} material={material} className="w-48 p-g4">
              <p className="font-mono text-label text-text">material=&quot;{material}&quot;</p>
              <p className="mt-g1 text-caption text-text-dim">elevação padrão do material</p>
            </Surface>
          ))}
        </Row>
        <OverlayDemos />
      </div>
    </GallerySection>
  )
}
