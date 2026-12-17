// Validação da fundação do design system (trilha D).
//
// 1. Mede a altura de todo <button> visível nas telas que usam os Buttons
//    legados e grava em .cm-drive/design-system-<label>.json. Rodar uma vez com
//    o build "antes" (Buttons da main) e outra com o "depois" e comparar com
//    e2e/scenarios/design-system-compare.ts — critério: mesma altura ±1px.
// 2. Com GALLERY=1, abre a galeria (Command Palette) e fotografa cada seção nos
//    4 temas (Sheet e Popover abertos ainda não são fotografados).
//
// Uso: LABEL=before|after [GALLERY=1] npx tsx e2e/scenarios/design-system-foundation.ts
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { captureLogs, screenshot } from '../driver/capture'
import { REPO_ROOT, launchApp } from '../driver/launch'
import { goToArea, openSettings, waitReady } from '../driver/nav'

const LABEL = process.env.LABEL ?? 'after'
const WITH_GALLERY = process.env.GALLERY === '1'
const THEMES = ['Vácuo', 'Sinal', 'Gelo', 'Papaia']
const OUT = join(REPO_ROOT, '.cm-drive')

interface ButtonBox {
  key: string
  height: number
  width: number
}

// Chave estável entre os dois builds: texto + title + aria-label (o build
// "depois" troca as classes, então elas não servem para casar os botões).
async function measureButtons(page: Page): Promise<ButtonBox[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('button'))
      .filter((b) => b.offsetParent !== null)
      .map((b) => {
        const r = b.getBoundingClientRect()
        const key = [b.textContent?.trim().slice(0, 40), b.title, b.getAttribute('aria-label')]
          .filter(Boolean)
          .join(' | ')
        return { key, height: Math.round(r.height * 10) / 10, width: Math.round(r.width) }
      })
      .filter((b) => b.key.length > 0),
  )
}

async function step(page: Page, name: string, report: Record<string, ButtonBox[]>) {
  await page.waitForTimeout(700)
  await screenshot(page, `ds-${LABEL}-${name}`)
  report[name] = await measureButtons(page)
}

async function openGallery(page: Page) {
  await page.keyboard.press('Control+k')
  const input = page.getByPlaceholder(/buscar|Buscar|comando/i).first()
  await input.fill('Design system')
  await page.waitForTimeout(300)
  await input.press('Enter')
  await page.locator('[data-testid^="gallery-"]').first().waitFor({ timeout: 10_000 })
}

async function shootGallery(page: Page) {
  const sections = page.locator('[data-testid^="gallery-"]')
  for (const theme of THEMES) {
    await page.getByRole('button', { name: theme, exact: true }).first().click()
    await page.waitForTimeout(400)
    const count = await sections.count()
    for (let i = 0; i < count; i++) {
      const section = sections.nth(i)
      const id = (await section.getAttribute('data-testid')) ?? `section-${i}`
      mkdirSync(join(OUT, 'screenshots'), { recursive: true })
      await section.screenshot({ path: join(OUT, 'screenshots', `ds-gallery-${theme}-${id}.png`) })
    }
  }
}

const { app, page } = await launchApp()
const { logFile, stop } = captureLogs(app, page)
const report: Record<string, ButtonBox[]> = {}
try {
  await waitReady(page)
  const htmlClass = await page.evaluate(() => document.documentElement.className)
  console.log(`[ds] <html class="${htmlClass}">`)
  await step(page, 'home', report)
  for (const area of ['features', 'design', 'diagrams', 'projects'] as const) {
    await goToArea(page, area)
    await step(page, area, report)
  }
  await openSettings(page)
  await step(page, 'settings', report)
  // Só dentro do modal: a sidebar atrás também tem um botão de sync (git pull).
  const sync = page
    .locator('[data-modal-overlay]')
    .getByRole('button', { name: /sincroniza|sync/i })
    .first()
  if (await sync.click({ timeout: 5_000 }).then(() => true, () => false)) {
    await step(page, 'settings-sync', report)
  }
  await page.keyboard.press('Escape')

  if (WITH_GALLERY) {
    await openGallery(page)
    await screenshot(page, `ds-${LABEL}-gallery-open`)
    await shootGallery(page)
  }
} finally {
  mkdirSync(OUT, { recursive: true })
  const file = join(OUT, `design-system-${LABEL}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2))
  console.log(`[ds] alturas → ${file}\n[ds] log → ${logFile}`)
  stop()
  await app.close()
}
