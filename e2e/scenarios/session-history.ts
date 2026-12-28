// No existing profile, live CLI or model calls. The first boot migrates a blank database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { screenshot } from '../driver/capture'
import { cleanCopy } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { launchApp, writeCopyPrefs } from '../driver/launch'
import { goToArea, toggleProject } from '../driver/nav'

const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const repo = join(fake.root, 'repo')
const codexHome = join(fake.home, '.codex')
const options = { userDataDir, env: { ...fake.env, CODEX_HOME: codexHome, CM_DRIVE_SAFE: '1' } }

try {
  mkdirSync(userDataDir)
  mkdirSync(repo)
  const boot = await launchApp(options)
  await boot.app.close()

  const mother = randomUUID()
  const child = randomUUID()
  const now = Date.now()
  const day = new Date(now)
  const folder = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) =>
    String(n).padStart(2, '0'),
  )
  const codex = join(codexHome, 'sessions', ...folder)
  const claude = join(fake.home, '.claude', 'projects', 'demo')
  mkdirSync(codex, { recursive: true })
  mkdirSync(claude, { recursive: true })
  const id = randomUUID()
  const payload = {
    id,
    cwd: repo,
    source: 'cli',
    originator: 'pitwall_' + child.replaceAll('-', '_'),
  }
  writeFileSync(
    join(codex, `rollout-${folder.join('-')}T12-00-00-${id}.jsonl`),
    JSON.stringify({ type: 'session_meta', payload }) + '\n',
  )
  await cleanCopy(userDataDir, (db) => {
    db.run(
      "INSERT INTO projects (id,name,created_at,updated_at,position) VALUES ('p','Demo',?,?,0)",
      [now, now],
    )
    db.run(
      "INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES ('r','p','API',?,0,?)",
      [repo, now],
    )
    const insert = `INSERT INTO sessions
      (id,repo_id,provider,cc_session_id,title,title_source,status,started_at,ended_at,spawn_args)
      VALUES (?,'r',?,?,?,'manual','exited',?,?,?)`
    db.run(insert, [
      child,
      'codex',
      null,
      'Revisão da API',
      now,
      now,
      JSON.stringify({ cwd: repo, handoffChild: true, permissionMode: 'plan' }),
    ])
    // More than one page, so a search must reach beyond the rendered rows.
    for (let i = 0; i < 50; i++) {
      const cc = randomUUID()
      const title = i === 0 ? 'Plano de entrega' : `Auditoria ${i}`
      const at = now - (i + 1) * 60_000
      db.run(insert, [i ? randomUUID() : mother, 'claude', cc, title, at, at, null])
      const path = join(claude, cc + '.jsonl')
      writeFileSync(
        path,
        JSON.stringify({ type: 'custom-title', sessionId: cc, customTitle: title }) + '\n',
      )
      utimesSync(path, new Date(at), new Date(at))
    }
    db.run(
      `INSERT INTO handoffs (id,mother_session_id,child_session_id,target_repo_id,task,
       composed_prompt,status,mode,created_at,updated_at,consumed_at,dismissed_at)
       VALUES (?,?,?,'r','review','review','done','plan',?,?,?,?)`,
      [randomUUID(), mother, child, now, now, now, now],
    )
  })
  writeCopyPrefs(userDataDir, {
    vault_root: fake.root,
    claude_command: fake.fakeCliPath('claude'),
    codex_command: fake.fakeCliPath('codex'),
    'app.showIntroOnBoot': 'false',
  })

  const { app, page } = await launchApp(options)
  const errors: string[] = []
  page.setDefaultTimeout(10000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  try {
    await goToArea(page, 'projects')
    const dialog = page.locator('[data-modal-overlay]')
    const provider = dialog.getByRole('combobox', { name: 'Provedor' })
    const role = dialog.getByRole('combobox', { name: 'Papel' })
    const rows = dialog.locator('li')
    await page.keyboard.press('Control+Shift+A')
    const start = Date.now()
    await dialog.getByRole('button', { name: 'Encerradas' }).click()
    await expect(rows).toHaveCount(50)
    console.log(`First 50 rows in ${Date.now() - start} ms`)
    await expect(rows.filter({ hasText: 'Revisão da API' })).toContainText(
      'Codex · Filha de Plano de entrega',
    )
    await expect(
      rows.filter({ has: page.getByText('Plano de entrega', { exact: true }) }),
    ).toContainText('Claude · Mãe')
    await screenshot(page, 'history-ended')
    const search = dialog.getByRole('textbox')
    await expect(dialog.getByText('Auditoria 49', { exact: true })).toHaveCount(0)
    await search.fill('Auditoria 49')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Auditoria 49')
    await search.clear()
    await dialog.getByRole('button', { name: /Mostrar mais/ }).click()
    await expect(rows).toHaveCount(51)
    await role.selectOption('independent')
    await expect(rows).toHaveCount(49)
    await provider.selectOption('claude')
    await role.selectOption('mother')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Plano de entrega')
    await provider.selectOption('codex')
    await expect(rows).toHaveCount(0)
    await role.selectOption('child')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Revisão da API')
    await screenshot(page, 'history-codex-child')
    await search.press('Escape')

    await page.getByRole('button', { name: 'Retomar Codex', exact: true }).click()
    await role.selectOption('child')
    await expect(dialog.getByRole('button', { name: /Revisão da API.*Retomar/ })).toBeEnabled()
    await screenshot(page, 'history-codex')
    await page.keyboard.press('Escape')

    await toggleProject(page, 'Demo')
    await page.getByTitle('Ações do repo').click()
    await page.getByRole('button', { name: 'Ver sessões…' }).click()
    await provider.selectOption('codex')
    await role.selectOption('child')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Revisão da API')
    await screenshot(page, 'history-repo')
    assert.deepEqual(errors, [])
  } finally {
    await app.close()
  }
} finally {
  fake.cleanup()
}
