// Real local git pulls and renderer. The release feed is simulated, with no
// installer or external remote involved.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { screenshot } from '../driver/capture'
import { cleanCopy } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { launchApp, writeCopyPrefs } from '../driver/launch'
import { goToArea, openSettings, waitReady } from '../driver/nav'

const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const options = { userDataDir, env: fake.env }

function git(...args: string[]) {
  execFileSync('git', args, {
    cwd: fake.root,
    env: { ...process.env, ...fake.env },
    stdio: 'pipe',
  })
}

function commit(message: string) {
  git(
    '-C',
    'origin',
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '--allow-empty',
    '-m',
    message,
  )
}

try {
  mkdirSync(userDataDir)
  const boot = await launchApp(options)
  await boot.app.close()
  git('init', '-b', 'main', 'origin')
  commit('Initial')
  const names = ['Alpha', 'Beta', 'Gamma', 'Delta']
  for (const name of names) git('clone', 'origin', name)
  commit('Advance')
  const now = Date.now()
  await cleanCopy(userDataDir, (db) => {
    db.run('INSERT INTO projects (id,name,created_at,updated_at,position) VALUES (?,?,?,?,?)', [
      'demo',
      'Demo',
      now,
      now,
      0,
    ])
    names.forEach((name, i) =>
      db.run(
        'INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES (?,?,?,?,?,?)',
        [name, 'demo', name, join(fake.root, name), i, now],
      ),
    )
  })
  writeCopyPrefs(userDataDir, { vault_root: fake.root, 'app.showIntroOnBoot': 'false' })
  const { app, page } = await launchApp(options)
  const errors: string[] = []
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  try {
    await goToArea(page, 'projects')
    await page.evaluate(() => {
      const notices: string[] = []
      window.api.notifications.onEvent((event) => {
        notices.push(event.title)
        document.body.dataset.notices = JSON.stringify(notices)
      })
    })
    await page.getByTitle(/git pull --ff-only em todos/).click()
    await page.getByText('4 atualizados', { exact: true }).waitFor()
    assert.equal(
      await page.evaluate(() => document.body.dataset.notices),
      '["Sincronização de repositórios"]',
    )
    await screenshot(page, 'repo-summary')
    await page.getByRole('button', { name: 'Dispensar' }).click()

    // Exercise the real preload. Simulate a check and a status already known
    // by the main process when the renderer reloads.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('updates:check')
      ipcMain.handle('updates:check', () => 'current')
    })
    await openSettings(page)
    await page.getByRole('button', { name: 'Sobre', exact: true }).click()
    await page.getByRole('button', { name: 'Verificar atualizações' }).click()
    await page.getByText('O Pitwall está atualizado.').waitFor()
    await screenshot(page, 'update-current')
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('updates:get-status')
      ipcMain.handle('updates:get-status', () => ({
        state: 'available',
        version: '1.2.3',
        format: 'deb',
      }))
      ipcMain.handle('updates:apply', (event) =>
        event.sender.send('update:status', { state: 'downloading', percent: 42 }),
      )
    })
    await page.reload()
    await waitReady(page)
    await page.getByText(/v1\.2\.3 disponível/).waitFor()
    await page.getByRole('button', { name: 'Dispensar' }).click()
    await openSettings(page)
    await page.getByRole('button', { name: 'Sobre', exact: true }).click()
    const action = page.getByRole('button', { name: 'Atualizar', exact: true })
    await action.waitFor()
    await screenshot(page, 'update-available')
    await action.click()
    await page.getByText(/42%/).waitFor()
    assert.deepEqual(errors, [])
    console.log(
      'PASS one summary for four pulls, manual check, replay, dismissal and download action',
    )
  } finally {
    await app.close()
  }
} finally {
  fake.cleanup()
}
