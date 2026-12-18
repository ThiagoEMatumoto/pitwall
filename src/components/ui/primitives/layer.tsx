import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'

// Camada = painel portalizado (Sheet, Popover) + os portais abertos de dentro dele.
// O DOM não sabe que um Menu portalizado no body "pertence" ao Popover que o abriu;
// a camada sabe, porque o portal se registra nela.
export interface Layer {
  parent: Layer | null
  modal: boolean
  contains(node: Node | null): boolean
  register(node: HTMLElement): () => void
}

const LayerContext = createContext<Layer | null>(null)

export function LayerProvider({ layer, children }: { layer: Layer; children: ReactNode }) {
  return <LayerContext.Provider value={layer}>{children}</LayerContext.Provider>
}

export function useCreateLayer(panelRef: RefObject<HTMLElement | null>, modal: boolean): Layer {
  const parent = useContext(LayerContext)
  const portals = useRef(new Set<HTMLElement>())
  const layer = useMemo<Layer>(
    () => ({
      parent,
      modal,
      contains(node) {
        if (!node) return false
        if (panelRef.current?.contains(node)) return true
        for (const portal of portals.current) if (portal.contains(node)) return true
        return false
      },
      register(node) {
        portals.current.add(node)
        // Sobe a cadeia: o portal do neto também conta como dentro do avô.
        const releaseParent = parent?.register(node)
        return () => {
          portals.current.delete(node)
          releaseParent?.()
        }
      },
    }),
    [parent, modal, panelRef],
  )
  // O painel da camada é ele mesmo um portal dentro da camada de cima.
  useLayerPortal(panelRef)
  return layer
}

/** Registra um node portalizado na camada mais próxima. Fora de camada, não faz nada. */
export function useLayerPortal(ref: RefObject<HTMLElement | null>): void {
  const layer = useContext(LayerContext)
  // Sem deps: o node monta e desmonta no render de quem o hospeda (ex.: o Menu abrindo).
  // Layout effect: registra ainda no commit, antes de quem consulta a camada decidir.
  useLayoutEffect(() => {
    const node = ref.current
    if (!layer || !node) return
    return layer.register(node)
  })
}

export function closestModal(layer: Layer | null): Layer | null {
  for (let l = layer; l; l = l.parent) if (l.modal) return l
  return null
}
