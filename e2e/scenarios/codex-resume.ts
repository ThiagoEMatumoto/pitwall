// App e terminal reais, CLI simulada no perfil descartável do drive-app.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
}else{
 emit('session_meta',{source:'cli',id,cwd:process.cwd(),originator:process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE})
}
emit('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:argv.includes('resume')?'Turno retomado':'Turno inicial'}]})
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
  const { app, page } = await launchApp(options)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  try {
    page.setDefaultTimeout(10000)
    await goToArea(page, 'projects')
    const first = await page.evaluate(() =>
      window.api.sessions.spawn({
        repoId: 'repo',
        provider: 'codex',
        permissionMode: 'plan',
        name: 'Revisão da entrega',
      }),
    )
    const history = () => page.evaluate(() => window.api.sessions.codexHistory())
    assert(
      await waitFor(
        page,
        'primeiro turno',
        async () =>
          (await page.evaluate((s) => window.api.sessions.codexMessages(s), first.id)).length === 1,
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
    await page.getByRole('button', { name: 'Mudar para Chat' }).last().click()
    const chat = page.getByTestId('codex-chat')
    for (const text of ['Turno inicial', 'Turno retomado'])
      await chat.getByText(text, { exact: true }).waitFor()
    const next = (await page.evaluate(() => window.api.sessions.listLiveGlobal())).find(
      (s) => s.provider === 'codex' && s.id !== first.id,
    )
    assert(next)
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
} finally {
  fake.cleanup()
}
