import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { LayerRow, type FlatRow } from './LayerRow'

it('permite chegar às ações de camada com Tab', () => {
  const row: FlatRow = {
    id: '1',
    node: { kind: 'frame' } as FlatRow['node'],
    label: 'Frame',
    depth: 0,
    parentId: null,
    hasChildren: true,
    expanded: true,
  }
  render(
    <LayerRow
      row={row}
      selected={false}
      hidden={false}
      locked={false}
      draggable
      onSelect={vi.fn()}
      onToggleExpand={vi.fn()}
      onRename={vi.fn()}
      onToggleHide={vi.fn()}
      onToggleLock={vi.fn()}
      onHover={vi.fn()}
    />,
  )
  for (const name of ['Recolher', 'Travar', 'Ocultar']) {
    const action = screen.getByRole('button', { name })
    expect(action.tabIndex).toBe(0)
    action.focus()
    expect(action).toHaveFocus()
  }
})
