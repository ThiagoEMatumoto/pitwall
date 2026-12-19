// Exercita a escolha de CLI até o processo que recebe os argumentos do spawn.
// App e PTYs reais, CLIs simuladas, sem banco ou credenciais do usuário.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createFakeHome } from '../driver/fake-home'
import { cleanCopy, waitFor } from '../driver/crew-seed'
import { launchApp, REPO_ROOT, writeCopyPrefs } from '../driver/launch'
import { goToArea, waitReady } from '../driver/nav'

const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const repo = join(fake.root, 'demo')
const out = join(REPO_ROOT, '.cm-drive', 'screenshots', 'create-provider-session')
for (const dir of [repo, userDataDir, out]) mkdirSync(dir, { recursive: true })
const options = { userDataDir, env: fake.env }
try {
  const boot = await launchApp(options)
  await boot.app.close()
  const now = Date.now()
  await cleanCopy(userDataDir, (db) => {
    db.run('INSERT INTO projects (id,name,created_at,updated_at,position) VALUES (?,?,?,?,?)', [
      'demo',
      'Demo',
      now,
      now,
      0,
    ])
    db.run(
      'INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES (?,?,?,?,?,?)',
      ['repo', 'demo', 'Projeto', repo, 0, now],
    )
  })
  writeCopyPrefs(userDataDir, {
    vault_root: fake.root,
    scratch_dir: repo,
    claude_command: fake.fakeCliPath('claude'),
    codex_command: fake.fakeCliPath('codex'),
    'app.showIntroOnBoot': 'false',
    'session.defaultPaneMode': JSON.stringify('chat'),
  })
  const { app, page } = await launchApp(options)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.setDefaultTimeout(10000)
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1000))
    await waitReady(page)
    await goToArea(page, 'projects')
    await page.getByText('Demo', { exact: true }).first().click()
    await page.getByTitle(`Nova sessão · ${repo}`).click()
    const dialog = page.locator('div.fixed.inset-0', { hasText: 'Nova sessão · Projeto' })
    const openCodex = async (name: string) => {
      await dialog.locator('[data-provider="codex"]').click()
      await dialog.getByText('Somente leitura').click()
      await dialog.getByPlaceholder('opcional').fill(name)
      if (name === 'Revisão') await page.screenshot({ path: join(out, 'codex.png') })
      await dialog.getByRole('button', { name: 'Abrir', exact: true }).click()
    }
    const count = (provider: 'codex' | 'claude') =>
      fake
        .readCliLog(provider)
        .split('\n')
        .filter((line) => line.startsWith('argv:')).length
    const verifyCodex = async (n: number) => {
      assert(await waitFor(page, 'spawn Codex ' + n, async () => count('codex') === n, 9000))
      assert.equal(count('claude'), 0)
      assert(
        await waitFor(
          page,
          'aba ' + n,
          async () => (await page.locator('.dv-tab').count()) === n,
          9000,
        ),
      )
      console.log('Codex', n)
    }
    await openCodex('Revisão')
    await verifyCodex(1)
    await page.locator('.xterm:visible').first().waitFor()
    await page.screenshot({ path: join(out, 'terminal.png') })
    await page.keyboard.press('Control+t')
    await verifyCodex(2)
    await page.keyboard.press('Control+n')
    const search = page.getByPlaceholder('Nova sessão — escolher repo…')
    await search.fill('Projeto')
    await search.press('Enter')
    await openCodex('Verificação')
    await verifyCodex(3)
    assert.equal(fake.readCliLog('codex').match(/-s read-only/g)?.length, 3)
    const quick = page.getByRole('group', { name: 'Sessão rápida' })
    await quick.getByText('Codex').click()
    await verifyCodex(4)
    await quick.getByText('Claude').click()
    assert(await waitFor(page, 'sessão rápida Claude', async () => count('claude') === 1, 9000))
    assert.equal(count('codex'), 4)
    assert.deepEqual(errors, [])
    console.log('PASS')
  } catch (error) {
    await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
    throw error
  } finally {
    await app.close()
  }
} finally {
  fake.cleanup()
}
