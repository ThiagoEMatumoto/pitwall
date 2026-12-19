// Perfil descartável. A cota do Codex vem de um evento local e a do Claude
// é entregue via IPC depois da abertura, sem usar credenciais.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createFakeHome } from '../driver/fake-home'
import { launchApp, REPO_ROOT } from '../driver/launch'

const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const codex = join(fake.root, '.codex')
const now = new Date()
const day = join(
  codex,
  'sessions',
  String(now.getFullYear()),
  String(now.getMonth() + 1).padStart(2, '0'),
  String(now.getDate()).padStart(2, '0'),
)
const out = join(REPO_ROOT, '.cm-drive', 'screenshots', 'provider-usage')
for (const dir of [day, out, userDataDir]) mkdirSync(dir, { recursive: true })
writeFileSync(
  join(day, 'rollout-test.jsonl'),
  JSON.stringify({
    type: 'event_msg',
    timestamp: now.toISOString(),
    payload: {
      type: 'token_count',
      rate_limits: {
        limit_id: 'codex',
        primary: {
          used_percent: 5,
          window_minutes: 10080,
          resets_at: Math.floor(Date.now() / 1000) + 86400,
        },
        secondary: null,
      },
    },
  }) + '\n',
)

const { app, page } = await launchApp({ userDataDir, env: { ...fake.env, CODEX_HOME: codex } })
const errors: string[] = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text())
})
try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 980))
  await page.getByRole('button', { name: 'Entrar no box', exact: true }).click({ timeout: 15000 })
  const widget = page.getByTestId('usage-widget')
  const bar = page.locator('[data-titlebar]')
  for (const presetId of ['slate', 'forest', 'ocean', 'ember', 'paper']) {
    await page.evaluate((id) => window.api.prefs.set('theme', { presetId: id }), presetId)
    // O tema é restaurado na inicialização. Refaça o ensaio com o novo renderer.
    await page.evaluate(() => window.api.prefs.set('app.showIntroOnBoot', false))
    await page.reload()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 980))
    await widget.getByText('Entre no Claude Code').waitFor({ timeout: 10000 })
    await widget.getByTestId('usage-codex-7d').waitFor({ timeout: 10000 })
    assert.equal(await widget.getByTestId('usage-codex-7d').textContent(), '7d 5%')
    assert.equal(await widget.getByTestId('usage-codex-5h').count(), 0)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('usage:status', {
        state: 'ok',
        fetchedAt: Date.now(),
        fiveHour: { utilization: 42, resetsAt: new Date(Date.now() + 3600000).toISOString() },
        sevenDay: { utilization: 100, resetsAt: new Date(Date.now() + 345600000).toISOString() },
      })
    })
    await widget.getByTestId('usage-7d').waitFor({ timeout: 5000 })
    assert.equal(await widget.getByTestId('usage-7d').textContent(), '7d 100%')
    for (const width of [1600, 1280, 900]) {
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 980),
        width,
      )
      await page.waitForFunction((w) => window.innerWidth === w, width, { timeout: 5000 })
      await page.waitForTimeout(250)
      const layout = await bar.evaluate((header) => {
        const meter = header.querySelector('[data-testid="usage-widget"]')!.getBoundingClientRect()
        const cluster = header.querySelector('[data-testid="titlebar-trailing"]')!
        const controls = cluster.lastElementChild!.getBoundingClientRect()
        return {
          width: meter.width,
          aligned:
            header.querySelector('[data-testid="usage-7d"]')!.getBoundingClientRect().left ===
            header.querySelector('[data-testid="usage-codex-7d"]')!.getBoundingClientRect().left,
          fits:
            controls.right <= innerWidth &&
            (!meter.width ||
              (header.querySelector('[data-testid="titlebar-search"]')!.getBoundingClientRect()
                .right <= meter.left &&
                meter.right <= controls.left &&
                header.getBoundingClientRect().bottom >= meter.bottom)),
        }
      })
      console.log(presetId, width, layout)
      assert(layout.fits && layout.aligned)
      if (width >= 1280) assert(layout.width > 0)
      await bar.screenshot({ path: join(out, `${presetId}-${width}.png`) })
    }
  }
  assert.deepEqual(errors, [])
  console.log('PASS')
} finally {
  await app.close()
}
