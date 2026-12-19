// Dois processos de CLI simulados. A descoberta MCP usa o servidor HTTP real,
// assim como os relatórios das filhas. Nenhum perfil existente é copiado.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, REPO_ROOT, writeCopyPrefs } from '../driver/launch'
import { goToArea } from '../driver/nav'
import { createFakeHome } from '../driver/fake-home'
import { cleanCopy, mcpAs, waitFor } from '../driver/crew-seed'
import { writeRoomClaudeStub } from '../driver/room-stub'
import type { PassBatonInput } from '../../shared/types/ipc'

const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const repo = join(fake.root, 'demo')
mkdirSync(repo)
mkdirSync(userDataDir)
const options = { userDataDir, env: fake.env }
try {
  const boot = await launchApp(options)
  await boot.app.close()
  const now = Date.now()
  await cleanCopy(userDataDir, (db) => {
    db.run('INSERT INTO projects (id,name,created_at,updated_at,position) VALUES (?,?,?,?,?)',
      ['demo', 'Demo', now, now, 0])
    db.run('INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES (?,?,?,?,?,?)',
      ['repo', 'demo', 'Projeto', repo, 0, now])
  })
  writeCopyPrefs(userDataDir, {
    vault_root: fake.root,
    claude_command: writeRoomClaudeStub(fake,
      join(REPO_ROOT, 'shared/tui/__fixtures__/claude-2.1.286-permission-bash.ansi')),
    codex_command: fake.fakeCliPath('codex'),
    'app.showIntroOnBoot': 'false',
    'handoffs.requireApproval': 'false',
  })
  const { app, page } = await launchApp(options)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  try {
    const { mother, children } = await page.evaluate(async () => {
      const repoId = 'repo'
      const mother = await window.api.sessions.spawn({ repoId, name: 'coordenadora' })
      const children = []
      for (const name of ['mapa', 'terminal', 'room', 'diagramas']) {
        const child = await window.api.sessions.spawn({ repoId, name, handoffChild: true })
        const { handoff } = await window.api.handoffs.createManual({
          repoId, motherSessionId: mother.id, task: 'Revisar ' + name, mode: 'plan',
        })
        await window.api.handoffs.markRunning({ id: handoff.id, childSessionId: child.id })
        children.push({ id: child.id, handoffId: handoff.id })
      }
      return { mother, children }
    })
    assert(mother.ccSessionId)
    assert(await waitFor(page, 'mãe e quatro filhas', async () => fake.readSessionFiles().length === 5))
    const graph = () => page.evaluate(() => window.api.sessionGraph.get())
    async function transfer(input: PassBatonInput) {
      const previous = new Set((await graph()).nodes.map((node) => node.sessionId))
      const result = page.evaluate((args) => window.api.baton.pass(args), input)
        .then((value) => ({ value }), (error) => ({ error }))
      let id = ''
      assert(await waitFor(page, 'sucessora', async () => {
        id = (await graph()).nodes.find((node) =>
          !previous.has(node.sessionId) && node.provider === input.provider)?.sessionId ?? ''
        return Boolean(id)
      }, 15_000))
      const client = await mcpAs(userDataDir, fake.root, id)
      assert((await client.listTools()).includes('handoff_list'))
      const outcome = await result
      if ('error' in outcome) throw outcome.error
      assert.equal(outcome.value.session.id, id)
      assert.equal(outcome.value.session.repoId, mother.repoId)
      const list = JSON.stringify(await client.call('handoff_list'))
      for (const child of children) assert(list.includes(child.handoffId))
      console.log('[baton] ' + input.provider + ' assumiu as quatro filhas')
      return { id, client }
    }
    const briefing = 'Acompanhe as quatro revisões em andamento. Aguarde o relatório de cada filha.'
    // O login de pasta pode bloquear a descoberta do MCP. O usuário precisa
    // interagir com a PTY antes do relink e conseguir cancelar sem perder o texto.
    await goToArea(page, 'projects')
    await page.keyboard.press('Control+Shift+KeyG')
    await page.getByTestId('session-map').waitFor()
    const card = page.locator(`[data-testid="session-card"][data-session-id="${mother.id}"]`)
    await card.waitFor()
    await page.locator('.react-flow__controls-fitview').click()
    await card.click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Passar o bastão da mãe/ }).click()
    await page.getByTestId('baton-mother-mode').waitFor()
    const textarea = page.getByTestId('baton-briefing')
    await textarea.fill(briefing)
    await page.getByRole('combobox', { name: /Abrir com/ }).selectOption('codex')
    await page.getByTestId('baton-confirm').click()
    await page.getByTestId('baton-connection').locator('.xterm').waitFor()
    await page.getByTestId('baton-cancel-connection').click()
    await page.getByTestId('baton-pass-error').waitFor()
    assert.equal(await textarea.inputValue(), briefing)
    assert((await graph()).nodes.find((n) => n.sessionId === mother.id)?.isMother)
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
    console.log('[baton] terminal visível antes do MCP, cancelamento preservou origem e briefing')

    const codex = await transfer({ ccSessionId: mother.ccSessionId, provider: 'codex', briefing })
    assert(await waitFor(page, 'Codex ocioso', async () =>
      (await graph()).nodes.some((node) => node.sessionId === codex.id && node.status === 'idle')))
    const next = await transfer({ codexSessionId: codex.id, provider: 'claude', briefing })
    for (const { id, handoffId } of children) {
      const child = await mcpAs(userDataDir, fake.root, id)
      await child.call('handoff_report', { handoffId, summary: 'Revisão concluída' })
      const result = await next.client.call('handoff_result', { handoffId })
      assert.equal(result.status, 'done')
    }
    assert.deepEqual(errors, [])
    console.log('[baton] PASS Claude → Codex → Claude com relatório após o retorno')
  } finally {
    await app.close()
  }
} finally {
  fake.cleanup()
}
