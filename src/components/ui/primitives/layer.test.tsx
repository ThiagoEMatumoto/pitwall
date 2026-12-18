import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { closestModal, LayerProvider, useCreateLayer, useLayerPortal, type Layer } from './layer'

const layers: Record<string, Layer> = {}

function TestLayer({
  name,
  modal = false,
  children,
}: {
  name: string
  modal?: boolean
  children?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const layer = useCreateLayer(ref, modal)
  useEffect(() => {
    layers[name] = layer
  })
  return (
    <LayerProvider layer={layer}>
      {createPortal(
        <div ref={ref} data-testid={name}>
          {children}
        </div>,
        document.body,
      )}
    </LayerProvider>
  )
}

function TestPortal({ name }: { name: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayerPortal(ref)
  return createPortal(<div ref={ref} data-testid={name} />, document.body)
}

describe('layer', () => {
  it('contains é recursivo: o portal do neto conta para o pai e para o avô', () => {
    render(
      <>
        <div data-testid="fora" />
        <TestLayer name="avo" modal>
          <TestLayer name="pai">
            <TestPortal name="neto" />
          </TestLayer>
        </TestLayer>
      </>,
    )
    const neto = screen.getByTestId('neto')
    // Três portais irmãos no body: a contenção não vem do DOM.
    expect(screen.getByTestId('avo').contains(neto)).toBe(false)
    expect(screen.getByTestId('pai').contains(neto)).toBe(false)

    expect(layers.pai.contains(neto)).toBe(true)
    expect(layers.avo.contains(neto)).toBe(true)
    expect(layers.avo.contains(screen.getByTestId('pai'))).toBe(true)
    expect(layers.avo.contains(screen.getByTestId('fora'))).toBe(false)
    expect(layers.avo.contains(null)).toBe(false)

    expect(layers.pai.parent).toBe(layers.avo)
    expect(closestModal(layers.pai)).toBe(layers.avo)
    expect(closestModal(layers.avo)).toBe(layers.avo)
  })

  it('o registro sai da camada (e dos ancestrais) no unmount', () => {
    const { rerender } = render(
      <TestLayer name="avo">
        <TestLayer name="pai">
          <TestPortal name="neto" />
        </TestLayer>
      </TestLayer>,
    )
    const neto = screen.getByTestId('neto')
    expect(layers.avo.contains(neto)).toBe(true)

    rerender(
      <TestLayer name="avo">
        <TestLayer name="pai" />
      </TestLayer>,
    )
    // O node segue em memória e contains(node) do próprio node seria true: o false
    // vem do registro removido, não do node ter saído do DOM.
    expect(layers.pai.contains(neto)).toBe(false)
    expect(layers.avo.contains(neto)).toBe(false)
  })

  it('useLayerPortal fora de qualquer camada não faz nada', () => {
    render(<TestPortal name="solto" />)
    expect(screen.getByTestId('solto')).toBeInTheDocument()
  })
})
