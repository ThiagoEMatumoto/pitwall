import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanCopy } from '../driver/crew-seed'
import { launchApp, writeCopyPrefs } from '../driver/launch'
import { FAKE_CODEX_DONE, createFakeHome, fakeCodexScript } from '../driver/fake-home'
import { waitReady } from '../driver/nav'
import { queryDb } from '../driver/inspect'
import type { LiveSessionInfo } from '../../shared/types/ipc'

// Provider Codex (experimental) de ponta a ponta com o stub fake-codex:
//   1. Ctrl+N → repo → "Codex (experimental)" → Abrir: a PTY sobe com as flags
//      do Codex (sandbox, aprovação, inline, MCP do Pitwall por -c) e o bearer
//      SÓ no env; sessions.provider='codex' sem cc_session_id.
//   2. A sessão aparece no SessionStrip e no mapa com o badge "Codex" e status
//      vivo — vindo da tela da PTY, já que o Codex não grava ~/.claude/sessions.
//   3. Um turno (o stub imprime ~3s) deixa a sessão 'working'; quando a tela
//      para, 'idle'. Sem espelho da tela não há prova de input livre (o overlay
//      de aprovação do Codex também é tela parada): "quando terminar" é recusado
//      sem escrever nada, "Enviar agora" também; falar com ele é pelo terminal.
// HOME fake + codex stub: nem o ~/.codex real nem a API são tocados.

const SCRATCH = process.env.CODEX_SCRATCH ?? join(tmpdir(), `codex-spawn-${Date.now()}`)
mkdirSync(SCRATCH, { recursive: true })
const fake = createFakeHome({ parentDir: SCRATCH })
// The model picker uses a separate app-server process, outside the session PTY.
writeFileSync(
  fake.fakeCliPath('codex'),
  `#!/usr/bin/env bash
if [ "$1" = "app-server" ]; then
  exec node -e '
    const lines = require("node:readline").createInterface({ input: process.stdin })
    lines.on("line", line => {
      const { method, id } = JSON.parse(line)
      if (method === "initialized") return
      const result = method === "initialize" ? { userAgent: "fake-codex" } : {
        data: [{
          model: "codex-test", displayName: "Codex Demo", defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{reasoningEffort: "medium"}, {reasoningEffort: "ultra"}]
        }]
      }
      console.log(JSON.stringify({ id, result }))
    })
  '
fi
${fakeCodexScript(fake.logDir)}`,
)
const SESSION_NAME = 'codex-e2e'
// Janela de estabilidade do pty-status (2s) + folga do tick (500ms).
const IDLE_SETTLE_MS = 2_000

const failures: string[] = []
function check(label: string, ok: boolean, detail = ''): void {
  console.log(`[codex] ${ok ? 'OK ' : 'FALHOU'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

// Bootstrap descartável para que o cenário também funcione sem perfil instalado.
const userData = join(SCRATCH, 'userdata')
const repo = join(fake.root, 'demo')
mkdirSync(userData)
mkdirSync(repo)
const first = await launchApp({ userDataDir: userData, env: fake.env })
await first.app.close()
const now = Date.now()
await cleanCopy(userData, (db) => {
  db.run('INSERT INTO projects (id,name,created_at,updated_at,position) VALUES (?,?,?,?,?)',
    ['demo', 'Demo', now, now, 0])
  db.run('INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES (?,?,?,?,?,?)',
    ['repo', 'demo', 'Projeto', repo, 0, now])
})
writeCopyPrefs(userData, {
  vault_root: fake.root,
  codex_command: fake.fakeCliPath('codex'),
  'app.showIntroOnBoot': 'false',
})

// ---------- 2ª subida: app real, HOME fake ----------
const { app, page } = await launchApp({ userDataDir: userData, env: fake.env })
const pageErrors: string[] = []
page.on('pageerror', (e) => pageErrors.push(e.stack ?? e.message))
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(`console: ${m.text()}`)
})

async function waitFor(label: string, fn: () => Promise<boolean>, timeoutMs = 30_000) {
  const started = Date.now()
  for (;;) {
    if (await fn()) return
    if (Date.now() - started > timeoutMs) {
      await page.screenshot({ path: join(SCRATCH, 'codex-timeout.png') }).catch(() => {})
      throw new Error(`timeout esperando: ${label}`)
    }
    await page.waitForTimeout(250)
  }
}

// Um processo de stub por sessão: o cenário só cria uma.
function codexLog(): string {
  const files = readdirSync(fake.logDir).filter((f) => f.startsWith('codex-'))
  return files.map((f) => readFileSync(join(fake.logDir, f), 'utf8')).join('')
}
const live = () =>
  page.evaluate(() => window.api.sessions.listLiveGlobal()) as Promise<LiveSessionInfo[]>
const codexLive = async () => (await live()).find((s) => s.provider === 'codex') ?? null

let sessionIdSeen = ''
try {
  await waitReady(page)

  // ---------- 1. criar pela UI ----------
  await page.keyboard.press('Control+n')
  const search = page.getByPlaceholder('Nova sessão — escolher repo…')
  await search.waitFor({ state: 'visible', timeout: 10_000 })
  await search.fill('Projeto')
  await search.press('Enter')
  const providerSeg = page.getByTestId('spawn-provider')
  await providerSeg.waitFor({ state: 'visible', timeout: 10_000 })
  await providerSeg.locator('[data-provider="codex"]').click()
  await page.getByPlaceholder('opcional').first().fill(SESSION_NAME)
  // Fixa o modo de permissão para conferir os argumentos da CLI.
  await page.getByRole('button', { name: 'Edita o workspace', exact: true }).click()
  await page.getByTestId('spawn-codex-model').selectOption('codex-test')
  await page.getByTestId('spawn-codex-effort').selectOption('ultra')
  const review = page.getByTestId('spawn-codex-auto-review')
  check('revisão automática exige escolha explícita', !(await review.isChecked()))
  await review.check()
  check(
    'Codex esconde o advisor do Claude',
    (await page.getByText('Advisor', { exact: true }).count()) === 0,
  )
  await page.screenshot({ path: join(SCRATCH, 'codex-1-dialog.png') })
  await page.getByRole('button', { name: 'Abrir', exact: true }).click()

  await waitFor('argv do stub', async () => codexLog().includes('argv:'))
  const argv =
    codexLog()
      .split('\n')
      .find((l) => l.startsWith('argv:')) ?? ''
  console.log('[codex]', argv)
  check('--no-alt-screen', argv.includes('--no-alt-screen'))
  check('-s workspace-write', /-s workspace-write/.test(argv))
  check('-a on-request', /-a on-request/.test(argv))
  check('modelo selecionado', argv.includes('-m codex-test'))
  check('esforço selecionado', /model_reasoning_effort=\\?"ultra\\?"/.test(argv))
  check('revisão automática', /approvals_reviewer=\\?"auto_review\\?"/.test(argv))
  check(
    'MCP do Pitwall por -c com o carimbo da sessão',
    /mcp_servers\.pitwall\.url=\\?"http:\/\/127\.0\.0\.1:\d+\/mcp\\?\?s=[0-9a-f-]{36}\\?"/.test(
      argv,
    ),
  )
  check(
    'bearer por env, não na linha de comando',
    /bearer_token_env_var=\\?"PITWALL_MCP_TOKEN\\?"/.test(argv) &&
      codexLog().includes('env-token: set'),
  )
  check('nada do claude no argv', !argv.includes('--session-id') && !argv.includes('--mcp-config'))

  // O app grava em WAL: com ele vivo, o id sai da lista viva; o banco é
  // conferido depois do close.
  await waitFor('sessão Codex na lista viva', async () => (await codexLive()) !== null)
  const sessionId = (await codexLive())?.id ?? ''
  sessionIdSeen = sessionId

  // ---------- 2. strip + status vivo ----------
  await waitFor(
    'sessão Codex ociosa depois do banner',
    async () => (await codexLive())?.status === 'idle',
  )
  const entry = await codexLive()
  check(
    'lista viva chaveada pelo sessions.id',
    !!sessionId && entry?.ccSessionId === sessionId,
    JSON.stringify(entry),
  )
  // Ctrl+N a partir da Home leva até Projetos, com a aba nova em foco.
  await waitFor(
    'Ctrl+N da Home leva a Projetos',
    async () => page.getByTestId('projects-view-map').isVisible(),
    10_000,
  )
  check('Ctrl+N a partir da Home leva a Projetos', true)
  const hud = (label: string) => page.locator('[role="status"]', { hasText: label })
  await waitFor('HUD da pane ocioso', async () => (await hud('Ocioso').count()) >= 1, 10_000)
  check('HUD da pane mostra Ocioso (status da PTY, não "Iniciando")', true)
  const badge = page.locator('[data-testid="provider-badge"][data-provider="codex"]')
  check('badge Codex no SessionStrip/aba', (await badge.count()) >= 1, String(await badge.count()))
  // A pane nasceu com a área oculta: o header só sai do tier 'narrow' depois de medir.
  await page.getByRole('button', { name: 'Mudar para Chat' }).click()
  await page.getByTestId('codex-chat').waitFor()
  await page.getByRole('button', { name: 'Abrir terminal', exact: true }).click()
  await page.getByTestId('codex-chat').waitFor({ state: 'detached' })
  check('Chat do Codex abre e volta ao terminal', true)
  await page.screenshot({ path: join(SCRATCH, 'codex-2-strip-idle.png') })

  // ---------- 3. working enquanto imprime, idle quando para ----------
  await page.evaluate((id) => window.api.sessions.write(id, 'primeiro turno\r'), sessionId)
  await waitFor(
    'working durante o turno',
    async () => (await codexLive())?.status === 'working',
    5000,
  )
  check('working enquanto o stub imprime', true)

  // "quando terminar" no meio do turno: recusado — não enfileira nem escreve.
  await page.keyboard.press('Control+Shift+Enter')
  await page.getByTestId('quick-composer').waitFor({ state: 'visible', timeout: 10_000 })
  const input = page.getByTestId('quick-input')
  await input.fill(`@${SESSION_NAME} segunda mensagem`)
  await page.getByTestId('when-on-idle').click()
  await input.press('End')
  await input.press('Enter')
  await page.waitForTimeout(600)
  const notice = await page
    .getByTestId('quick-notice')
    .innerText()
    .catch(() => '')
  check(
    'quando terminar no Codex: recusado por falta de espelho',
    /espelho da tela/.test(notice),
    notice,
  )
  await page.screenshot({ path: join(SCRATCH, 'codex-3-refused.png') })
  await waitFor('fim do turno', async () => (await codexLive())?.status === 'idle', 15_000)
  await page.waitForTimeout(IDLE_SETTLE_MS)
  check('nada da fila chegou ao stdin', !codexLog().includes('stdin: segunda mensagem'))

  // "Enviar agora" também é recusado: o status da PTY nunca diz 'waiting', então
  // o overlay de aprovação parado parece ocioso e o \r o aprovaria.
  await input.fill(`@${SESSION_NAME} mensagem agora`)
  await page.getByTestId('when-now').click()
  await input.press('End')
  await input.press('Enter')
  await page.waitForTimeout(600)
  const nowNotice = await page
    .getByTestId('quick-notice')
    .innerText()
    .catch(() => '')
  check(
    'enviar agora no Codex: recusado, aponta o terminal',
    /terminal dela/.test(nowNotice),
    nowNotice,
  )
  await page.keyboard.press('Escape')
  await page.waitForTimeout(800)
  check('nada do "agora" chegou ao stdin', !codexLog().includes('stdin: mensagem agora'))

  // Falar com o Codex é pelo terminal dele: digitar no xterm chega ao stdin.
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type('terceira mensagem')
  await page.keyboard.press('Enter')
  await waitFor(
    'stdin recebe o envio agora',
    async () => codexLog().includes('stdin: terceira mensagem'),
    10_000,
  )
  const hudStarted = Date.now()
  await waitFor('HUD trabalhando', async () => (await hud('Trabalhando').count()) >= 1, 5000)
  check('HUD da pane acompanha o turno (Trabalhando)', true, `${Date.now() - hudStarted}ms`)
  check(
    'o stub viu o turno terminar',
    codexLog().includes(FAKE_CODEX_DONE) || codexLog().includes('turn-end'),
  )

  // ---------- 4. mapa ----------
  await page.getByTestId('projects-view-map').click()
  const card = page.locator(`[data-testid="session-card"][data-session-id="${sessionId}"]`)
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  check(
    'badge Codex no cartão do mapa',
    (await card.locator('[data-testid="provider-badge"][data-provider="codex"]').count()) === 1,
  )
  const cardStatus = (
    await card
      .getByTestId('card-status')
      .first()
      .innerText()
      .catch(() => '')
  ).trim()
  check(
    'status do cartão ≠ encerrada',
    cardStatus !== '' && !/encerrad/i.test(cardStatus),
    cardStatus,
  )
  await page.screenshot({ path: join(SCRATCH, 'codex-5-map.png') })

  console.log('[codex] page errors:', pageErrors.length ? pageErrors.join('\n') : 'nenhum')
  check('sem erros no renderer', pageErrors.length === 0)
  console.log('[codex] screenshots em', SCRATCH)
} finally {
  const proc = app.process()
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 15_000))])
  try {
    proc.kill('SIGKILL')
  } catch {
    // já saiu
  }
  fake.cleanup()
}

const rows = (await queryDb(
  userData,
  `SELECT id, provider, cc_session_id, title FROM sessions WHERE title = '${SESSION_NAME}'`,
)) as Array<{ id: string; provider: string; cc_session_id: string | null; title: string }>
check(
  "sessions.provider='codex' sem cc_session_id, mesmo id da lista viva",
  rows.length === 1 &&
    rows[0].provider === 'codex' &&
    rows[0].cc_session_id === null &&
    rows[0].id === sessionIdSeen,
  JSON.stringify(rows),
)

if (failures.length > 0) {
  console.error(`[codex] ${failures.length} falha(s): ${failures.join('; ')}`)
  process.exit(1)
}
console.log('[codex] PASS')
