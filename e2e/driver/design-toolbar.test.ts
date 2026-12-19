import { describe, expect, it, vi } from 'vitest'
import type { Page } from 'playwright'
import { closeStudioVersions, openStudioVersions, setStudioZoom, studioZoomLabel } from './design-toolbar'

function fixture(initialPanel = '', keepParent = true) {
  let active = initialPanel
  let modal = false
  const actions: string[] = []
  const toolbar = {
    getByRole: (_role: string, { name }: { name: string }) => ({
      click: async () => {
        actions.push(name)
        active = active === name ? '' : name
      },
      textContent: async () => '100%',
    }),
  }
  const page = {
    getByRole: (role: string, { name }: { name: string | RegExp }) => {
      if (role === 'group') return { locator: () => toolbar }
      const isVisible = () => typeof name === 'string' ? name === active : modal
      return {
        isVisible,
        waitFor: async ({ state }: { state: string }) => expect(isVisible()).toBe(state === 'visible'),
        getByTitle: (title: string) => ({ click: async () => actions.push(title) }),
        getByTestId: (id: string) => ({
          click: async () => {
            actions.push(id)
            modal = true
            if (!keepParent) active = ''
          },
        }),
      }
    },
    keyboard: { press: vi.fn(async () => { modal = false }) },
  } as unknown as Page
  return { page, actions }
}

describe('Design Studio toolbar scenarios', () => {
  it('opens zoom for fit, then leaves the canvas clear', async () => {
    const { page, actions } = fixture()
    await setStudioZoom(page, 'fit')
    expect(actions).toEqual(['Zoom', 'Ajustar à tela (Ctrl+0)', 'Zoom'])
  })

  it('reuses the open panel and reads the persistent zoom label', async () => {
    const { page, actions } = fixture('Zoom')
    await setStudioZoom(page, 'selection')
    expect(actions).toEqual(['Zoom 100% na seleção (Ctrl+1)', 'Zoom'])
    expect(await studioZoomLabel(page)).toBe('100%')
  })

  it.each([true, false])('closes the sheet and remaining parent, keepParent=%s', async (keep) => {
    const { page, actions } = fixture('', keep)
    await openStudioVersions(page)
    await closeStudioVersions(page)
    expect(page.keyboard.press).toHaveBeenCalledWith('Escape')
    expect(actions).toEqual(['Mais ações', 'design-versions-button', ...(keep ? ['Mais ações'] : [])])
  })
})
