import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { launchApp, writeCopyPrefs } from '../driver/launch'
import { captureLogs } from '../driver/capture'
import {
  cleanCopy,
  closeOverlays,
  liveGlobal,
  spawnSession,
  waitFor as seedWaitFor,
} from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { queryDb } from '../driver/inspect'
import { goToArea, waitReady } from '../driver/nav'

// Os 3 caminhos até a Room (feat/room-entry-points) no app buildado, HOME fake +
// stub do claude, cópia do perfil (CM_DRIVE_SAFE=1):
//   1 Ctrl+` (com a dica única na 1ª abertura) · 2 "Abrir Room" no painel da feature do mapa ·
//   3 item "Room" da barra lateral (+ badge igual ao "N no box" da TitleBar).
// Rodar: npm run rebuild:native && npm run build, então
//   ROOM_SHOTS=<dir> npx tsx e2e/scenarios/room-entry-points.ts

const SHOTS = process.env.ROOM_SHOTS ?? join(tmpdir(), `room-entry-points-${Date.now()}`)
mkdirSync(SHOTS, { recursive: true })

const out = {
  checks: [] as Array<{ ok: boolean; label: string }>,
  notes: [] as string[],
  shots: [] as string[],
  pageerrors: [] as string[],
}

function check(ok: boolean, label: string): boolean {
  out.checks.push({ ok, label })
  console.log(`[room-entry] ${ok ? 'PASS' : 'FAIL'} — ${label}`)
  return ok
}

const waitFor = (page: Page, label: string, fn: () => Promise<boolean>, timeoutMs?: number) =>
  seedWaitFor(page, label, fn, timeoutMs, out.notes)

async function shot(page: Page, name: string): Promise<void> {
  const path = join(SHOTS, `${name}.png`)
  await page.screenshot({ path }).catch(() => {})
  out.shots.push(path)
}

const room = (page: Page) => page.getByTestId('feature-room')
const roomTitle = async (page: Page) =>
  (
    await page
      .getByTestId('room-title')
      .innerText()
      .catch(() => '')
  ).trim()
const numberIn = (text: string | null | undefined) => Number.parseInt(text ?? '', 10) || 0

async function leaveRoom(page: Page): Promise<void> {
  await closeOverlays(page)
  await goToArea(page, 'overview')
  await waitFor(page, 'fora da Room', async () => !(await room(page).isVisible()))
}

async function run(): Promise<void> {
  const fake = createFakeHome({ parentDir: tmpdir() })
  const first = await launchApp()
  await first.app.close()
  const userData = first.userDataCopy
  const repos = (
    await queryDb<{ id: string; label: string; path: string }>(
      userData,
      'SELECT id, label, path FROM repos ORDER BY label',
    )
  ).filter(
    (r, i, all) => r.path?.startsWith('/') && all.filter((x) => x.label === r.label).length === 1,
  )
  const features = await queryDb<{ id: string; title: string }>(
    userData,
    "SELECT id, title FROM features WHERE status NOT IN ('done','archived') AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 1",
  )
  if (repos.length < 1 || features.length < 1) throw new Error('cópia sem repo / feature')
  const F = features[0].id
  const title = features[0].title
  out.notes.push(`feature: ${title} (${F})`)
  await cleanCopy(userData)
  writeCopyPrefs(userData, {
    claude_command: fake.fakeCliPath('claude'),
    keybindings: null,
    'app.showIntroOnBoot': JSON.stringify(false),
    'session.defaultPaneMode': JSON.stringify('terminal'),
    'handoffs.requireApproval': JSON.stringify(false),
  })

  const { app, page } = await launchApp({ userDataDir: userData, env: fake.env })
  const logs = captureLogs(app, page)
  out.notes.push(`log: ${logs.logFile}`)
  page.on('pageerror', (e) => out.pageerrors.push(e.message))
  try {
    await waitReady(page)
    await page
      .locator('.spl-skip')
      .click({ timeout: 3000 })
      .catch(() => {})
    // Perfil copiado = "depois do update": a dica ainda não foi vista nele.
    await page.evaluate(() => localStorage.removeItem('cm:room-hint-seen'))

    // Mãe na feature: sem card no mapa, o Ctrl+` não lista a feature.
    const before = new Set((await liveGlobal(page)).map((s) => s.id))
    await spawnSession(page, repos[0].label)
    let M = ''
    await waitFor(page, 'mãe viva', async () => {
      M = (await liveGlobal(page)).find((s) => !before.has(s.id))?.id ?? ''
      return !!M
    })
    await page.evaluate(([s, f]) => (window as any).api.sessions.setFeature(s, f), [M, F])
    await waitFor(page, 'mãe na lane da feature', async () =>
      page.evaluate(
        async ([s, f]) => {
          const g = await (window as any).api.sessionGraph.get()
          const lane = g.lanes.find((l: any) => l.kind === 'feature' && l.featureId === f)
          return !!lane?.repos.some((r: any) => r.sessionIds.includes(s))
        },
        [M, F],
      ),
    )
    await page.waitForTimeout(1200)

    // ---- 1. Ctrl+`: a dica aparece uma vez, confirmar leva à Room
    await goToArea(page, 'overview')
    await page.keyboard.down('Control')
    await page.keyboard.press('Backquote')
    await page.waitForTimeout(600)
    const hint = page.getByTestId('feature-switcher-room-hint')
    check(await hint.isVisible(), '1: dica na 1ª abertura do Ctrl+`')
    check(
      /agora abre a Room da feature/.test(await hint.innerText().catch(() => '')),
      '1: texto da dica',
    )
    await shot(page, '1-switcher-hint')
    const opt = page.locator(`[data-testid="feature-switcher"] [role="option"][data-key="${F}"]`)
    for (let i = 0; i < 20 && (await opt.getAttribute('aria-selected')) !== 'true'; i++) {
      await page.keyboard.press('Tab')
      await page.waitForTimeout(80)
    }
    await page.keyboard.up('Control')
    await waitFor(page, 'Room pelo Ctrl+`', async () => room(page).isVisible())
    check((await roomTitle(page)) === title, '1: Ctrl+` abre a Room da feature')
    await leaveRoom(page)
    await page.keyboard.down('Control')
    await page.keyboard.press('Backquote')
    await page.waitForTimeout(600)
    check(
      (await page.getByTestId('feature-switcher').isVisible()) && !(await hint.isVisible()),
      '1: 2ª abertura sem dica',
    )
    await page.keyboard.press('Escape')
    await page.keyboard.up('Control')

    // ---- 2. "Abrir Room" no painel da feature do mapa (ação secundária)
    // O card da Home que tinha o botão saiu; o mesmo OpenRoomButton segue no painel.
    await leaveRoom(page)
    await goToArea(page, 'projects')
    const map = page.getByTestId('session-map')
    // A vista do mapa persiste entre subidas e o atalho alterna: só aperta se fechado.
    await map.waitFor({ state: 'visible', timeout: 2500 }).catch(() => {})
    if (!(await map.isVisible())) await page.keyboard.press('Control+Shift+KeyG')
    const laneHeader = page.locator(
      `[data-testid="lane-feature"][data-feature-id="${F}"] [data-testid="feature-card-header"]`,
    )
    await waitFor(page, 'raia de F no mapa', () => laneHeader.isVisible(), 10_000)
    await laneHeader.click()
    const panelBtn = page.getByTestId('feature-panel-open-room')
    await waitFor(page, 'painel da feature', () => panelBtn.isVisible(), 10_000)
    if (check(await panelBtn.isVisible(), '2: painel da feature tem "Abrir Room"')) {
      check(
        (await panelBtn.getAttribute('data-feature-id')) === F,
        '2: o botão do painel é da feature aberta',
      )
      await shot(page, '2-panel-button')
      await panelBtn.click()
      await waitFor(page, 'Room pelo painel', async () => room(page).isVisible())
      check(
        (await roomTitle(page)) === title,
        `2: botão do painel abre a Room daquela feature (${title})`,
      )
    }

    // ---- 3. Item "Room" da barra lateral: abre a última Room, badge = TitleBar
    await leaveRoom(page)
    const railBadge = page.getByTestId('rail-room-badge')
    const titleBadge = page.getByTestId('titlebar-attention-badge')
    const rail = (await railBadge.count()) ? numberIn(await railBadge.innerText()) : 0
    const bar = (await titleBadge.count()) ? numberIn(await titleBadge.innerText()) : 0
    check(rail === bar, `3: badge da Room (${rail}) = "N no box" da TitleBar (${bar})`)
    await shot(page, '3-rail')
    // B2b: a barra abre "Todas as mães"; o tile da mãe (Enter) leva à sala de F.
    await page.getByTestId('rail-room').click()
    const tile = page.locator(`[data-testid="mother-tile"][data-tile="${M}"]`)
    check(
      await waitFor(page, 'Todas as mães pela barra', () => tile.isVisible()),
      '3: item "Room" abre Todas as mães, com o tile da mãe',
    )
    await shot(page, '3-all-mothers')
    await tile.focus()
    await page.keyboard.press('Enter')
    await waitFor(page, 'Room pelo tile', async () => room(page).isVisible())
    check((await roomTitle(page)) === title, '3: Enter no tile abre a sala da feature')
    await shot(page, '3-room')
  } finally {
    await app.close()
  }
}

try {
  await run()
} finally {
  check(out.pageerrors.length === 0, `0 pageerror (${out.pageerrors.length})`)
  const failed = out.checks.filter((c) => !c.ok)
  writeFileSync(join(SHOTS, 'report.json'), JSON.stringify(out, null, 2))
  console.log(
    `[room-entry] ${out.checks.length - failed.length}/${out.checks.length} PASS · ${SHOTS}`,
  )
  if (failed.length > 0) process.exitCode = 1
}
