// App e terminal reais, CLI simulada no perfil descartável do drive-app.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { goToArea } from '../driver/nav'
import { launchApp, REPO_ROOT, writeCopyPrefs } from '../driver/launch'
import { createFakeHome } from '../driver/fake-home'
import { cleanCopy, waitFor } from '../driver/crew-seed'

const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const repo = join(fake.root, 'repo')
const out = join(REPO_ROOT, '.cm-drive', 'screenshots', 'codex-resume')
const cli = join(fake.root, 'codex-stub')
for (const dir of [repo, userDataDir, out]) mkdirSync(dir, { recursive: true })
const options = { userDataDir, env: { ...fake.env, CODEX_HOME: join(fake.home, '.codex') } }

const errors: string[] = []
async function launchProfile() {
  const run = await launchApp(options)
  run.page.setDefaultTimeout(10000)
  run.page.on('pageerror', (e) => errors.push(e.message))
  run.page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  return run
}

async function checkConversation(page: Page, resumes: number) {
  await page
    .getByTestId('session-pane')
    .getByRole('button', { name: /Revisão da entrega$/ })
    .waitFor()
  await page.getByRole('button', { name: 'Mudar para Chat' }).last().click()
  const chat = page.getByTestId('codex-chat')
  await chat.getByText('Turno inicial', { exact: true }).waitFor()
  const turns = chat.getByText('Turno retomado', { exact: true })
  await turns.nth(resumes - 1).waitFor()
  assert.equal(await turns.count(), resumes)

  const live = await page.evaluate(() => window.api.sessions.listLiveGlobal())
  assert.equal(live.length, 1)
  assert.equal(live[0].provider, 'codex')
  assert.equal(live[0].autoTitle, 'Revisão da entrega')
  assert.equal(live[0].autoTitleSource, 'prompt')
  const { openPanes } = await page.evaluate(() => window.api.workspace.getBootState())
  assert.equal(openPanes.length, 1)
  const [pane] = openPanes
  assert.equal(pane.provider, 'codex')
  assert.equal(pane.ccSessionId, null)
  assert.equal(pane.codexSessionId, live[0].id)
  assert(pane.paneId)
  return { id: live[0].id, paneId: pane.paneId }
}

try {
  writeFileSync(
    cli,
    `#!/usr/bin/env node
const fs=require('node:fs'), path=require('node:path')
const argv=process.argv.slice(2)
if(argv[argv.indexOf('-s')+1] !== 'read-only') process.exit(1)
const id='12345678-0000-4000-8000-000000000001'
const d=new Date()
const dir=path.join(process.env.CODEX_HOME,'sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'))
fs.mkdirSync(dir,{recursive:true})
const log=path.join(dir,'rollout-2026-05-19T23-59-04-'+id+'.jsonl')
function emit(type,payload){fs.appendFileSync(log,JSON.stringify({type,payload})+'\\n')}
if(argv.includes('resume')){
 if(argv.at(-1)!==id || !fs.existsSync(log)) process.exit(2)
 const interrupt=path.join(__dirname,'interrupt-resume')
 if(fs.existsSync(interrupt)){
  fs.unlinkSync(interrupt)
  console.log('Update complete. Restart Codex.')
  setTimeout(()=>process.exit(0),1200)
  return
 }
}else{
 emit('session_meta',{source:'cli',id,cwd:process.cwd(),originator:process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE})
 emit('event_msg',{type:'user_message',message:'Revisão da entrega.'})
}
emit('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:argv.includes('resume')?'Turno retomado':'Turno inicial'}]})
console.log('Codex ready')
setInterval(()=>{},5000)
`,
    { mode: 0o700 },
  )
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
    codex_command: cli,
    'app.showIntroOnBoot': 'false',
  })
  const { app, page } = await launchProfile()
  const sessionIds = new Set<string>()
  let originalPaneId: string
  try {
    await goToArea(page, 'projects')
    const first = await page.evaluate(() =>
      window.api.sessions.spawn({
        repoId: 'repo',
        provider: 'codex',
        permissionMode: 'plan',
      }),
    )
    const history = () => page.evaluate(() => window.api.sessions.codexHistory())
    assert(
      await waitFor(
        page,
        'primeiro turno',
        async () =>
          (await page.evaluate((s) => window.api.sessions.codexMessages(s), first.id)).length === 2,
      ),
    )
    assert(
      await waitFor(page, 'título automático do terminal', async () =>
        page.evaluate(
          async () =>
            (await window.api.sessions.listLiveGlobal())[0]?.autoTitle === 'Revisão da entrega',
        ),
      ),
    )
    assert.equal((await history()).length, 0)
    await page.evaluate((s) => window.api.sessions.kill(s), first.id)
    assert(
      await waitFor(page, 'conversa encerrada', async () =>
        (await history()).some((h) => h.available),
      ),
    )
    await page.getByRole('button', { name: 'Retomar Codex', exact: true }).click()
    const button = page.getByRole('button', { name: /Revisão da entrega.*Retomar/ })
    await button.waitFor()
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(out, 'historico.png') })
    await button.click()
    const next = await checkConversation(page, 1)
    assert.notEqual(next.id, first.id)
    originalPaneId = next.paneId
    sessionIds.add(first.id)
    sessionIds.add(next.id)
    assert.equal((await history()).length, 0)
    await assert.rejects(
      page.evaluate((s) => window.api.sessions.resumeCodex(s), first.id),
      /já está aberta/,
    )
    const summary = await page.evaluate(
      (s) => window.api.baton.distill({ codexSessionId: s, localOnly: true }),
      next.id,
    )
    assert(summary.includes('Turno retomado'))
    await page.screenshot({ path: join(out, 'chat.png') })
    assert.deepEqual(errors, [])
    console.log('PASS retomada somente leitura, sem duplicar a sessão, chat e briefing local')
  } catch (e) {
    await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
    throw e
  } finally {
    await app.close()
  }
  for (const restart of [1, 2, 3]) {
    if (restart < 3) writeFileSync(join(fake.root, 'interrupt-resume'), '')
    const reopened = await launchProfile()
    try {
      await goToArea(reopened.page, 'projects')
      if (restart < 3) {
        const interrupted = reopened.page.getByTestId('dormant-pane')
        await interrupted.getByRole('alert').filter({ hasText: 'Codex' }).waitFor()
        const saved = await reopened.page.evaluate(() => window.api.workspace.getBootState())
        assert.equal(saved.openPanes.length, 1)
        assert.equal(saved.openPanes[0].paneId, originalPaneId)
        assert.equal(saved.openPanes[0].provider, 'codex')
        const retry = interrupted.getByRole('button', { name: 'Retomar Revisão da entrega' })
        await retry.waitFor()
        if (restart === 1) {
          await reopened.page.screenshot({ path: join(out, 'interrupted.png') })
          await retry.click()
        } else {
          await reopened.page.keyboard.press('Control+Shift+A')
          const dialog = reopened.page.locator('[data-modal-overlay]')
          await dialog.getByRole('button', { name: 'Encerradas' }).click()
          await dialog.getByRole('combobox', { name: 'Provedor' }).selectOption('codex')
          await dialog.getByRole('button', { name: /Revisão da entrega.*Codex/ }).click()
        }
      }
      const restored = await checkConversation(reopened.page, restart + 1)
      assert.equal(restored.paneId, originalPaneId)
      assert(!sessionIds.has(restored.id))
      sessionIds.add(restored.id)
      await reopened.page.screenshot({ path: join(out, `restart-${restart}.png`) })
      assert.deepEqual(errors, [])
    } catch (e) {
      await reopened.page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
      throw e
    } finally {
      await reopened.app.close()
    }
  }
  console.log('PASS retomada pela aba, pelo histórico e pelo boot, sem duplicar a conversa')
} finally {
  fake.cleanup()
}
