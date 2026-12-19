import { useEffect, useRef, useState } from 'react'
import { RotateCw } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { designApi, diagramsApi } from '@/lib/ipc'
import { loadExcalidrawUtils } from '@/features/diagrams/excalidraw-lazy'
import { diagramExportState, useDiagramScheme } from '@/features/diagrams/diagram-thumbnail'
import type { DesignArtboard } from '@shared/types/design'
import type { ArtifactLive } from './useArtifactLive'

// Previews read-only do painel lateral. Nenhum dos dois monta o editor:
// - diagrama: SVG exportado da cena atual (uma segunda instância do Excalidraw
//   custaria dezenas de MB e brigaria pelo estado de diagramsStore.selected);
// - design: PNG do artboard renderizado pelo main (design:export). O iframe
//   pitwall-design:// do canvas depende do designStore, que só segura UM
//   documento aberto; montá-lo aqui trocaria o doc do editor por baixo.

// Escritas em rajada (write_html seguido de styles) viram uma captura só.
const RECAPTURE_DEBOUNCE_MS = 450

function PreviewSkeleton() {
  return (
    <div className="flex h-full w-full items-center justify-center p-g5" aria-busy>
      <div className="aspect-[4/3] w-full max-w-md rounded-card bg-[var(--color-surface-2)] motion-safe:animate-pulse" />
    </div>
  )
}

function PreviewError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-g3 px-g5 text-center text-ui text-[var(--color-text-dim)]">
      <p>{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="flex items-center gap-g1 rounded-control border border-[var(--color-border)] px-g2 py-g1 text-caption text-[var(--color-text)] hover:bg-[var(--color-surface-2)] focus-ring"
      >
        <Icon as={RotateCw} size={12} />
        Tentar de novo
      </button>
    </div>
  )
}

export function DiagramPreview({ id, live }: { id: string; live: ArtifactLive }) {
  const scheme = useDiagramScheme()
  const hostRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const [diagram, utils] = await Promise.all([diagramsApi.get(id), loadExcalidrawUtils()])
        if (cancelled) return
        const elements = (diagram?.scene.elements ?? []).filter(
          (e) => !(e as { isDeleted?: boolean }).isDeleted,
        )
        if (elements.length === 0) {
          setState('empty')
          return
        }
        const svg = await utils.exportToSvg({
          elements: elements as never,
          appState: diagramExportState(),
          files: null,
          // O SVG vai para o DOM, onde as fontes do Excalidraw já estão
          // carregadas. Inlinar faria subset de glifos, que cai num new
          // Function bloqueado pela CSP (4 erros no console por preview).
          skipInliningFonts: true,
        })
        if (cancelled || !hostRef.current) return
        svg.removeAttribute('width')
        svg.removeAttribute('height')
        svg.setAttribute('class', 'h-auto max-h-full w-full')
        svg.setAttribute('role', 'img')
        svg.setAttribute('aria-label', diagram?.title ?? 'Diagrama')
        hostRef.current.replaceChildren(svg)
        setState('ready')
      } catch {
        if (!cancelled) setState('error')
      }
    }, RECAPTURE_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [id, live.revision, retry, scheme])

  return (
    <div className="relative h-full w-full overflow-auto">
      {state === 'loading' && <PreviewSkeleton />}
      {state === 'empty' && (
        <p className="flex h-full items-center justify-center text-ui text-[var(--color-text-dim)]">
          Diagrama vazio por enquanto.
        </p>
      )}
      {state === 'error' && (
        <PreviewError
          message="Não deu para desenhar o diagrama."
          onRetry={() => setRetry((n) => n + 1)}
        />
      )}
      <div
        ref={hostRef}
        className={`m-g4 flex items-start justify-center rounded-card border border-[var(--color-border)] bg-[var(--color-surface-2)] p-g3 motion-safe:transition-opacity motion-safe:duration-(--duration-base) ${
          state === 'ready' ? 'opacity-100' : 'pointer-events-none absolute inset-0 opacity-0'
        }`}
      />
    </div>
  )
}

export function DesignPreview({ docId, live }: { docId: string; live: ArtifactLive }) {
  const [artboards, setArtboards] = useState<DesignArtboard[]>([])
  const [picked, setPicked] = useState<string | null>(null)
  const [image, setImage] = useState<string | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  const [retry, setRetry] = useState(0)
  // Segue o artboard que o Claude está tocando até o usuário escolher outro.
  const followAgent = picked === null
  const artboardId = (followAgent ? live.focusArtboardId : picked) ?? artboards[0]?.id ?? null

  useEffect(() => {
    let cancelled = false
    void designApi.documentGet(docId).then((doc) => {
      if (cancelled || !doc) return
      setArtboards(doc.pages.flatMap((p) => p.artboards))
    })
    return () => {
      cancelled = true
    }
  }, [docId, live.revision])

  useEffect(() => {
    if (!artboardId) {
      setState(artboards.length === 0 ? 'empty' : 'loading')
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const res = await designApi.export({ artboardId, format: 'png', scale: 1 })
        if (cancelled) return
        setImage(`data:image/png;base64,${res.data}`)
        setState('ready')
      } catch {
        if (!cancelled) setState('error')
      }
    }, RECAPTURE_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [artboardId, live.revision, retry, artboards.length])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {artboards.length > 1 && (
        <div
          role="tablist"
          aria-label="Artboards"
          className="flex shrink-0 gap-g1 overflow-x-auto border-b border-[var(--color-border)] px-g3 py-g2 [scrollbar-width:none]"
        >
          {artboards.map((ab) => {
            const active = ab.id === artboardId
            return (
              <button
                key={ab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPicked(ab.id === live.focusArtboardId ? null : ab.id)}
                className={`shrink-0 rounded-control px-g2 py-g0h text-caption motion-safe:transition-colors focus-ring ${
                  active
                    ? 'bg-[var(--color-surface-2)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-dim)] hover:text-[var(--color-text)]'
                }`}
              >
                {ab.name}
              </button>
            )
          })}
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-auto">
        {state === 'loading' && !image && <PreviewSkeleton />}
        {state === 'empty' && (
          <p className="flex h-full items-center justify-center px-g5 text-center text-ui text-[var(--color-text-dim)]">
            Nenhum artboard ainda. Ele aparece aqui assim que o Claude criar o primeiro.
          </p>
        )}
        {state === 'error' && (
          <PreviewError
            message="Não deu para renderizar o artboard."
            onRetry={() => setRetry((n) => n + 1)}
          />
        )}
        {image && state !== 'error' && (
          <img
            src={image}
            alt=""
            draggable={false}
            className="mx-auto my-g4 block h-auto w-[calc(100%-2rem)] rounded-card shadow-elevation-1 motion-safe:transition-opacity motion-safe:duration-(--duration-base)"
          />
        )}
      </div>
    </div>
  )
}
