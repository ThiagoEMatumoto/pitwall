// Validação da fundação do design system (trilha D).
//
// 1. Mede altura, largura e transbordo do rótulo de todo <button> visível nas
//    telas que usam os Buttons legados e grava em
//    .cm-drive/design-system-<label>[-w<WIN_W>].json. Rodar uma vez com o build
//    "antes" (Buttons da main) e outra com o "depois" e comparar com
//    e2e/scenarios/design-system-compare.ts — critério: mesma altura e largura
//    ±1px, e nenhum rótulo que passa a transbordar.
//    WIN_W (ex.: 900) estreita a janela: o BrowserWindow nasce 1400x900 sem
//    opção de tamanho, então o cenário redimensiona depois do boot e confere com
//    window.innerWidth antes de cada tela (o resize às vezes se perde). O
//    minWidth da janela é 900.
// 2. Com GALLERY=1, abre a galeria (Command Palette) e fotografa cada seção nos
//    4 temas (Sheet e Popover abertos ainda não são fotografados).
//
// Uso: LABEL=before|after [WIN_W=900] [GALLERY=1] npx tsx e2e/scenarios/design-system-foundation.ts
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { captureLogs, screenshot } from '../driver/capture'
import { REPO_ROOT, launchApp } from '../driver/launch'
import { goToArea, openSettings, waitReady } from '../driver/nav'

const LABEL = process.env.LABEL ?? 'after'
const WIN_W = process.env.WIN_W ? Number(process.env.WIN_W) : null
const WIN_H = 900
if (WIN_W !== null && !Number.isInteger(WIN_W)) {
  throw new Error(`WIN_W inválido: ${process.env.WIN_W}`)
}
const WITH_GALLERY = process.env.GALLERY === '1'
const THEMES = ['Vácuo', 'Sinal', 'Gelo', 'Papaia']
const OUT = join(REPO_ROOT, '.cm-drive')
const SUFFIX = WIN_W === null ? '' : `-w${WIN_W}`

interface ButtonBox {
  key: string
  label: string
  height: number
  width: number
  // Conteúdo mais largo que a caixa: rótulo cortado ou vazando.
  overflow: boolean
}

interface Report {
  window: { requested: number | null; innerWidth: number; innerHeight: number }
  // innerWidth no momento da medição de cada tela.
  innerWidthByScreen: Record<string, number>
  screens: Record<string, ButtonBox[]>
}

// Chave estável entre os dois builds: texto + title + aria-label (o build
// "depois" troca as classes, então elas não servem para casar os botões).
async function measureButtons(page: Page): Promise<ButtonBox[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('button'))
      .filter((b) => b.offsetParent !== null)
      .map((b) => {
        const r = b.getBoundingClientRect()
        const label = b.textContent?.trim().replace(/\s+/g, ' ').slice(0, 80) ?? ''
        const key = [b.textContent?.trim().slice(0, 40), b.title, b.getAttribute('aria-label')]
          .filter(Boolean)
          .join(' | ')
        return {
          key,
          label,
          height: Math.round(r.height * 10) / 10,
          width: Math.round(r.width * 10) / 10,
          overflow: b.scrollWidth > b.clientWidth + 1,
        }
      })
      .filter((b) => b.key.length > 0),
  )
}

const readInnerWidth = (page: Page) => page.evaluate(() => window.innerWidth)

// setContentSize e não setSize: a janela é frameless, mas o que importa para o
// layout é a área do conteúdo. Reaplica até o innerWidth bater.
async function ensureWindowWidth(page: Page): Promise<number> {
  let width = await readInnerWidth(page)
  if (WIN_W === null) return width
  for (let attempt = 0; attempt < 5 && Math.abs(width - WIN_W) > 1; attempt++) {
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        const win = BrowserWindow.getAllWindows()[0]
        win?.unmaximize()
        win?.setContentSize(size.w, size.h)
      },
      { w: WIN_W, h: WIN_H },
    )
    await page.waitForTimeout(400)
    width = await readInnerWidth(page)
  }
  if (Math.abs(width - WIN_W) > 1) {
    console.warn(`[ds] janela não chegou a ${WIN_W}px: innerWidth=${width}`)
  }
  return width
}

async function step(page: Page, name: string, report: Report) {
  await page.waitForTimeout(700)
  report.innerWidthByScreen[name] = await ensureWindowWidth(page)
  await screenshot(page, `ds-${LABEL}${SUFFIX}-${name}`)
  report.screens[name] = await measureButtons(page)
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
const report: Report = {
  window: { requested: WIN_W, innerWidth: 0, innerHeight: 0 },
  innerWidthByScreen: {},
  screens: {},
}
try {
  await waitReady(page)
  report.window.innerWidth = await ensureWindowWidth(page)
  report.window.innerHeight = await page.evaluate(() => window.innerHeight)
  console.log(
    `[ds] janela: innerWidth=${report.window.innerWidth} innerHeight=${report.window.innerHeight}` +
      (WIN_W === null ? '' : ` (pedido ${WIN_W})`),
  )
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
    await screenshot(page, `ds-${LABEL}${SUFFIX}-gallery-open`)
    await shootGallery(page)
  }
} finally {
  mkdirSync(OUT, { recursive: true })
  const file = join(OUT, `design-system-${LABEL}${SUFFIX}.json`)
  writeFileSync(file, JSON.stringify(report, null, 2))
  const overflowing = Object.values(report.screens)
    .flat()
    .filter((b) => b.overflow).length
  console.log(
    `[ds] medidas → ${file} (${overflowing} botão(ões) transbordando)\n[ds] log → ${logFile}`,
  )
  stop()
  await app.close()
}
