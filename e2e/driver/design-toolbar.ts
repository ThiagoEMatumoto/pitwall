import type { Page } from 'playwright'

// Design Studio shares the window with other areas that also have "Mais ações".
// Only the trigger belongs to the editor. The panel is a portal under body.
function trigger(page: Page, name: 'Zoom' | 'Mais ações') {
  return page
    .getByRole('group', { name: 'Ferramentas', exact: true })
    .locator('..')
    .getByRole('button', { name, exact: true })
}

async function openPanel(page: Page, name: 'Zoom' | 'Mais ações') {
  const panel = page.getByRole('dialog', { name, exact: true })
  if (!(await panel.isVisible())) await trigger(page, name).click()
  await panel.waitFor({ state: 'visible' })
  return panel
}

export async function setStudioZoom(page: Page, mode: 'fit' | 'selection') {
  const panel = await openPanel(page, 'Zoom')
  const title = mode === 'fit' ? 'Ajustar à tela (Ctrl+0)' : 'Zoom 100% na seleção (Ctrl+1)'
  await panel.getByTitle(title, { exact: true }).click()
  // Leave the canvas unobstructed for the next interaction or capture.
  if (await panel.isVisible()) await trigger(page, 'Zoom').click()
  await panel.waitFor({ state: 'hidden' })
}

export function studioZoomLabel(page: Page) {
  return trigger(page, 'Zoom').textContent()
}

const historySheet = (page: Page) => page.getByRole('dialog', { name: /^Histórico — / })

export async function openStudioVersions(page: Page) {
  const panel = await openPanel(page, 'Mais ações')
  await panel.getByTestId('design-versions-button').click()
  await historySheet(page).waitFor({ state: 'visible' })
}

export async function closeStudioVersions(page: Page) {
  await page.keyboard.press('Escape')
  await historySheet(page).waitFor({ state: 'hidden' })
  const panel = page.getByRole('dialog', { name: 'Mais ações', exact: true })
  if (await panel.isVisible()) await trigger(page, 'Mais ações').click()
  await panel.waitFor({ state: 'hidden' })
}
