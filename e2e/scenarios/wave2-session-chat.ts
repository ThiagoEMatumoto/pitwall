// Capturas para a revisão de design da Wave 2 (visão Chat da Sessão): prosa,
// ferramentas (isolada e em grupo), cards de decisão pendentes e respondidos,
// hover, foco de teclado, menção no composer e o Pista recolhido/expandido, nos
// temas Vácuo (slate) e Claro (paper), a 900 px e na largura cheia (1600).
// DR_THEMES=slate limita os temas; DR_OUT muda a pasta de saída.
//
// Perfil LIMPO, como wave2-design-review.ts: um boot de bootstrap cria o app.db
// num userData vazio no tmpdir; depois só dados fictícios (projeto "Demo", repos
// descartáveis) e o stub do claude (room-stub) num HOME fake.
//
// De onde vem cada card:
// - prosa, ferramentas, plano aprovado e pergunta respondida: transcript sintético
//   (e2e/driver/session-chat-transcript.ts) gravado no HOME fake, no mesmo arquivo
//   em que o stub anexa as linhas dele; o main acha o JSONL pelo poll de transcript
//   ainda inexistente (chat-transcript-service.ts, startTailPoll);
// - permissão e pergunta pendentes: tela real da CLI que o stub desenha no PTY ao
//   receber uma linha com PEDE-PERMISSAO (o arquivo da tela é trocado antes de cada
//   pedido: permissão 2.1.316 na largura do pane, 50 ou 12 colunas, ou pergunta
//   2.1.317 estreitada). O stub não redesenha na largura nova: a permissão é desenhada
//   já na largura medida; a pergunta, larga e depois estreitada. Quem fica sem card
//   pula hover e foco com nota;
// - permissão enviada: o stub espera 3 s antes de limpar a tela depois do dígito
//   (patch no script gerado, só no sandbox), o que segura o card "Enviado".
//
// Rodar (com out/ buildado e nativos na ABI do Electron), sem pipe na saída:
//   npx tsx e2e/scenarios/wave2-session-chat.ts > <log> 2>&1
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Locator } from 'playwright'
import { cleanCopy, closeOverlays } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { REPO_ROOT, launchApp, writeCopyPrefs } from '../driver/launch'
import { writeRoomClaudeStub } from '../driver/room-stub'
import {
  SESSION_CHAT_MARKER,
  SESSION_CHAT_PROMPT,
  narrowPermissionScreen,
  narrowQuestionScreen,
  sessionChatJsonl,
} from '../driver/session-chat-transcript'
import { pistaLayout } from './wave2-measure'
import { CHILD_HIBERNATE_AFTER_MIN_PREF, HIBERNATE_AFTER_MIN_PREF } from '../../shared/hibernate'

const RUN_ID = Date.now()
const OUT = join(REPO_ROOT, '.cm-drive', 'screenshots', process.env.DR_OUT ?? 'wave2-session-chat')
const SANDBOX = join(tmpdir(), `w2-chat-${RUN_ID}`)
const UD = join(SANDBOX, 'userdata')
mkdirSync(OUT, { recursive: true })
mkdirSync(UD, { recursive: true })
const ALL_THEMES = [
  { id: 'slate', name: 'vacuo' },
  { id: 'paper', name: 'claro' },
] as const
const THEMES = process.env.DR_THEMES
  ? ALL_THEMES.filter((t) => process.env.DR_THEMES!.split(',').includes(t.id))
  : ALL_THEMES
const WIDTHS = [
  { tag: '900', w: 900, h: 1000 },
  { tag: 'cheia', w: 1600, h: 1000 },
] as const
type Width = (typeof WIDTHS)[number]
const ACT = 8000
const CHAT_REPO = 'demo-chat'
const FIXTURES = join(REPO_ROOT, 'shared/tui/__fixtures__')
// A captura .ansi da pergunta tem 120 colunas e saltos até a coluna 108: no pane do chat
// ela quebrava e o parser não a reconhecia. O stub desenha a versão estreita da mesma tela.
const QUESTION_FIXTURE = join(FIXTURES, 'claude-2.1.317-question-multi-other.txt')
// A permissão vai desenhada já na largura do pane, como a CLI real redesenharia: com 3
// panes, ~55 colunas a 1600 px e ~13-14 a 900 px. A captura do 2.1.316 (com "Sempre
// permitir") sai em 50 e em 12 colunas; uma tela mais larga que o pane quebra no xterm
// e o card perde o comando e o escopo (narrowPermissionScreen).
const PERM_SOURCE = join(FIXTURES, 'claude-2.1.316-permission-bash-curl.txt')
const permCols = (W: Width) => (W.tag === 'cheia' ? 50 : 12)
// Largura em que o stub desenha o resto: ele não redesenha no SIGWINCH. A pergunta não
// cabe em 13 colunas (só "4. Type something" tem 17), então é desenhada larga e
// estreitada; a 900 ela só fica enquanto ninguém reler a tela (ver prepareDecision).
const DRAW = WIDTHS[WIDTHS.length - 1]
const PERM_LINE = 'Agora pode rodar o curl de verificação do endpoint de faturas. PEDE-PERMISSAO'
const QUESTION_LINE =
  'Antes de aplicar nas multas, me pergunte as cores do relatório. PEDE-PERMISSAO'

const notes: string[] = []
const measures: Array<Record<string, unknown>> = []
const files: Array<{ name: string; w: number; h: number }> = []
const say = (m: string) => console.log(`[sc] ${m}`)
type Status = 'PASS' | 'FAIL' | 'N-A'
const checks: Record<string, { status: Status; evidence: unknown }> = {}
const check = (k: string, status: Status, evidence: unknown) => {
  checks[k] = { status, evidence }
  say(`${status} ${k} ${JSON.stringify(evidence).slice(0, 400)}`)
}

// ---------------- sandbox ----------------
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' })
const REPOS = [CHAT_REPO, 'demo-api', 'demo-web']
for (const r of REPOS) {
  const d = join(SANDBOX, 'repos', r)
  mkdirSync(join(d, 'src', 'faturas'), { recursive: true })
  writeFileSync(join(d, 'README.md'), '# Demo\n\nRepositório fictício para capturas.\n')
  writeFileSync(join(d, 'src', 'faturas', 'juros.ts'), 'export const TAXA_DIARIA = 0.00033\n')
  git(d, 'init', '-q')
  git(d, 'add', '.')
  git(d, 'commit', '-qm', 'init')
}
const fake = createFakeHome({ parentDir: SANDBOX })
// A tela que o stub desenha no próximo PEDE-PERMISSAO: o cenário troca o arquivo.
const LIVE_SCREEN = join(SANDBOX, 'tela-viva.ansi')
const QUESTION_SCREEN = narrowQuestionScreen(readFileSync(QUESTION_FIXTURE, 'utf8'))
const permScreen = (W: Width) =>
  narrowPermissionScreen(readFileSync(PERM_SOURCE, 'utf8'), permCols(W))
writeFileSync(LIVE_SCREEN, permScreen(DRAW))
const roomStub = writeRoomClaudeStub(fake, LIVE_SCREEN)
const ANSWER_BRANCH = '[1-9]) menu=0;'
const stubSrc = readFileSync(roomStub, 'utf8')
const answerDelayed = stubSrc.includes(ANSWER_BRANCH)
if (answerDelayed)
  writeFileSync(roomStub, stubSrc.replace(ANSWER_BRANCH, '[1-9]) sleep 3; menu=0;'))
else notes.push('stub sem o ramo do dígito esperado: o card "Enviado" pode sumir antes do print')

async function closeApp(app: { close: () => Promise<void> }) {
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 15_000))])
}
// Uma vez por launch (não é vigia): o GNOME não deixa janela nova roubar o foco de
// quem está digitando em outra, e a janela coberta para de receber quadros.
async function raiseOnce(app: ElectronApplication) {
  await app
    .evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w?.setAlwaysOnTop(true)
      w?.moveTop()
      w?.focus()
    })
    .catch(() => {})
}

// ---------------- 1. bootstrap: app.db num perfil vazio ----------------
{
  const boot = await launchApp({ userDataDir: UD, env: { ...fake.env } })
  await raiseOnce(boot.app)
  const root = await boot.page
    .locator('input')
    .first()
    .inputValue({ timeout: 30_000 })
    .catch(() => '')
  notes.push(`pasta-raiz sugerida: ${root}`)
  if (root.startsWith(SANDBOX))
    await boot.page
      .getByRole('button', { name: 'Entrar no box', exact: true })
      .click({ timeout: 10_000 })
      .catch((e) => notes.push(`Entrar no box: ${(e as Error).message.split('\n')[0]}`))
  else notes.push('pasta-raiz fora do sandbox: não entrei no box')
  try {
    await boot.page.getByTestId('rail-projects').waitFor({ state: 'visible', timeout: 45_000 })
  } catch (e) {
    notes.push(`bootstrap sem rail: ${(e as Error).message.split('\n')[0]}`)
  }
  await boot.page.waitForTimeout(2000)
  await closeApp(boot.app)
}
if (!existsSync(join(UD, 'app.db'))) {
  say('FAIL bootstrap: app.db não foi criado')
  rmSync(SANDBOX, { recursive: true, force: true })
  process.exit(1)
}
const NOW = Date.now()
await cleanCopy(UD, (db: any) => {
  db.run(
    'INSERT INTO projects (id, name, color, icon, created_at, updated_at, position) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['demo', 'Demo', '#4F8EF7', null, NOW, NOW, -1],
  )
  for (const [i, r] of REPOS.entries())
    db.run(
      'INSERT INTO repos (id, project_id, label, path, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [r, 'demo', r, join(SANDBOX, 'repos', r), i, NOW],
    )
})
writeCopyPrefs(UD, {
  claude_command: roomStub,
  codex_command: fake.fakeCliPath('codex'),
  keybindings: null,
  'app.showIntroOnBoot': JSON.stringify(false),
  'session.defaultPaneMode': JSON.stringify('chat'),
  'handoffs.requireApproval': JSON.stringify(false),
  [HIBERNATE_AFTER_MIN_PREF]: JSON.stringify(0),
  [CHILD_HIBERNATE_AFTER_MIN_PREF]: JSON.stringify(0),
  'gpu.disabled': JSON.stringify(false),
  'gpu.disabledByUser': JSON.stringify(false),
  'sessions.mothersAndAttentionOnly': JSON.stringify(false),
  theme: JSON.stringify({ presetId: 'slate' }),
})
delete process.env.CM_DISABLE_GPU

// ---------------- 2. sessão de captura ----------------
const { app, page } = await launchApp({ userDataDir: UD, env: { ...fake.env } })
await raiseOnce(app)
const electronProc = app.process()
process.on('exit', () => {
  try {
    electronProc.kill('SIGKILL')
  } catch {
    // já saiu
  }
})
page.on('dialog', (d) => {
  notes.push(`dialog inesperado: ${d.message()}`)
  void d.dismiss()
})
const consoleErrors: string[] = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200))
})
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 200)}`))

const sleep = (ms: number) => page.waitForTimeout(ms)
const shim = () => page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)')
async function waitFor(label: string, f: () => Promise<boolean>, timeoutMs = 20_000) {
  const t0 = Date.now()
  for (;;) {
    if (await f().catch(() => false)) return true
    if (Date.now() - t0 > timeoutMs) {
      notes.push(`timeout: ${label}`)
      return false
    }
    await sleep(300)
  }
}
function pngSize(file: string) {
  const b = readFileSync(file)
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}
async function frames(ms = 1200): Promise<number> {
  await shim()
  return page.evaluate(
    (ms) =>
      new Promise<number>((resolve) => {
        let n = 0
        const end = performance.now() + ms
        const tick = () => {
          n++
          if (performance.now() < end) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        setTimeout(() => resolve(n), ms + 100)
      }),
    ms,
  )
}
class NoFrames extends Error {}
async function requireFrames(where: string) {
  if ((await frames()) === 0) throw new NoFrames(`sem quadros em ${where}`)
}
type Clip = { x: number; y: number; width: number; height: number }
async function shot(name: string, clip?: Clip) {
  try {
    await page.screenshot({ path: join(OUT, name), timeout: 10_000, ...(clip ? { clip } : {}) })
    files.push({ name, ...pngSize(join(OUT, name)) })
  } catch (e) {
    notes.push(`screenshot ${name} falhou: ${(e as Error).message.split('\n')[0]}`)
    await requireFrames(`screenshot ${name}`)
  }
}
async function boxOf(target: Locator) {
  const b = await target.boundingBox({ timeout: 3000 })
  if (!b) throw new Error('sem bounding box')
  return b
}
// Recorte em volta de um elemento, preso à janela.
async function clipAround(target: Locator, pad: number, W: { w: number; h: number }) {
  const b = await boxOf(target)
  const x = Math.max(0, Math.floor(b.x - pad))
  const y = Math.max(0, Math.floor(b.y - pad))
  return {
    x,
    y,
    width: Math.min(W.w, Math.ceil(b.x + b.width + pad)) - x,
    height: Math.min(W.h, Math.ceil(b.y + b.height + pad)) - y,
  }
}
async function setWin(w: number, h: number) {
  for (let i = 0; i < 3; i++) {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win.isMaximized()) win.unmaximize()
        win.setContentSize(w, h)
      },
      [w, h],
    )
    await sleep(700)
    const inner = await page.evaluate(() => innerWidth)
    if (Math.abs(inner - w) <= 4) return
    notes.push(`setSize ${w}x${h} se perdeu (tentativa ${i + 1}): ${inner}`)
  }
}
const rail = (id: string) => page.getByTestId(`rail-${id}`)
async function goArea(id: string) {
  await rail(id).click({ timeout: ACT })
  await sleep(700)
  if ((await frames(500)) === 0) await requireFrames(`área ${id}`)
}
async function waitBoot() {
  await rail('projects').waitFor({ state: 'visible', timeout: 30_000 })
  await page
    .locator('.spl-skip')
    .click({ timeout: 2500 })
    .catch(() => {})
  await shim()
}
const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
const dock = page.getByTestId('pista-dock')
async function ensurePista(want: boolean) {
  if (((await dock.getAttribute('data-expanded')) === 'true') !== want) {
    await page.getByTestId('pista-toggle').click({ timeout: ACT })
    await sleep(600)
  }
}
type Live = { id: string; ccSessionId: string | null; status: string; repo: { id: string } | null }
const live = () =>
  page.evaluate(() => (window as any).api.sessions.listLiveGlobal()) as Promise<Live[]>
const stubPid = (cc: string) =>
  fake.readSessionFiles().find((f) => f.data.sessionId === cc)?.data.pid ?? null
const writePty = (id: string, data: string) =>
  page.evaluate(([id, data]) => (window as any).api.sessions.write(id, data), [id, data])

async function spawn(label: string): Promise<Live> {
  const before = new Set((await live()).map((s) => s.id))
  await blur()
  await page.keyboard.press('Control+n')
  const search = page.getByPlaceholder('Nova sessão — escolher repo…')
  await search.waitFor({ state: 'visible', timeout: 10_000 })
  await search.fill(label)
  await search.press('Enter')
  const dialog = page.locator('div.fixed.inset-0', { hasText: `Nova sessão · ${label}` })
  await dialog.waitFor({ state: 'visible', timeout: 10_000 })
  const standard = dialog.getByRole('button', { name: 'Padrão', exact: true })
  if (await standard.count()) await standard.first().click()
  const chat = dialog.getByRole('button', { name: 'Chat', exact: true })
  if (await chat.count()) await chat.first().click()
  await dialog.getByPlaceholder('opcional').first().fill(label)
  await dialog.getByRole('button', { name: 'Abrir', exact: true }).click()
  let row: Live | undefined
  const ok = await waitFor(`sessão ${label}`, async () => {
    row = (await live()).find((s) => s.repo?.id === label && !before.has(s.id) && !!s.ccSessionId)
    return !!row && stubPid(row.ccSessionId!) !== null
  })
  if (!ok || !row) throw new Error(`a sessão ${label} não subiu`)
  return row
}
async function setStatus(s: Live, status: 'busy' | 'idle') {
  const pid = stubPid(s.ccSessionId ?? '')
  if (pid === null) throw new Error(`sem stub para ${s.id}`)
  fake.setStatus(pid, status)
  const shown = status === 'busy' ? 'working' : status
  await waitFor(
    `status ${shown}`,
    async () => (await live()).find((r) => r.id === s.id)?.status === shown,
  )
}

// ---------------- chat ----------------
const chatRows = () => page.getByTestId('chat-rows').filter({ hasText: SESSION_CHAT_MARKER })
const chatVisible = () => chatRows().isVisible()
const visibleOne = (l: Locator) => l.filter({ visible: true }).last()
const permCard = () => visibleOne(page.getByTestId('permission-card'))
const questionCard = () =>
  visibleOne(page.getByText('Claude perguntou', { exact: true })).locator(
    'xpath=ancestor::*[@data-pending][1]',
  )
const composer = () => visibleOne(page.locator('[aria-label^="Escreva um prompt"]'))
const toolRows = () => chatRows().locator('button[aria-expanded]')
// Resumo do grupo de 3: o único botão de ferramenta sem alvo de arquivo, terminando no total.
const groupHeader = () =>
  toolRows().filter({ hasNotText: 'juros' }).filter({ hasText: /3\s*$/ }).first()

let chatSession: Live | null = null
async function chatStatus() {
  return (await live()).find((s) => s.id === chatSession?.id)?.status
}
async function focusChat(): Promise<boolean> {
  if (await chatVisible().catch(() => false)) return true
  await goArea('projects')
  await ensurePista(true)
  const main = dock.locator(`[data-pista-card-main][aria-label^="${CHAT_REPO} · "]`).first()
  if (await main.count()) await main.click({ timeout: ACT }).catch(() => {})
  await ensurePista(false)
  if (await waitFor('chat visível pelo Pista', () => chatVisible(), 10_000)) return true
  // Transcript que nasceu depois do pane: remonta o chat (Terminal e volta).
  const toTerm = visibleOne(page.getByRole('button', { name: 'Mudar para Terminal' }))
  if (await toTerm.count()) {
    await toTerm.click({ timeout: ACT })
    await sleep(1200)
  }
  const toChat = visibleOne(page.getByRole('button', { name: 'Mudar para Chat' }))
  if (await toChat.count()) await toChat.click({ timeout: ACT })
  return waitFor('chat visível após remontar', () => chatVisible(), 20_000)
}
async function scrollChat(to: 'top' | 'bottom') {
  if (to === 'top') {
    const earlier = chatRows().locator('xpath=..').getByText('Mostrar mensagens anteriores')
    for (let i = 0; i < 5 && (await earlier.count()); i++) {
      await earlier.first().click({ timeout: ACT })
      await sleep(400)
    }
  }
  await chatRows().evaluate((rows, to) => {
    const sc = rows.closest('.overflow-y-auto') as HTMLElement | null
    if (sc) sc.scrollTop = to === 'top' ? 0 : sc.scrollHeight
  }, to)
  await sleep(500)
}
async function center(target: Locator) {
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await sleep(500)
}

async function pendingCard(kind: 'permissao' | 'pergunta'): Promise<boolean> {
  const card = kind === 'permissao' ? permCard() : questionCard()
  return (
    (await card.count()) > 0 &&
    (await card.getAttribute('data-pending', { timeout: 3000 })) === 'true'
  )
}
// Tira o stub de qualquer menu: com status waiting ele engole tudo que não é dígito.
async function resetStub() {
  if ((await chatStatus()) !== 'waiting') return
  await writePty(chatSession!.id, '1')
  await waitFor('stub fora do menu', async () => (await chatStatus()) === 'idle', 15_000)
}
// Pede uma tela de decisão ao stub e espera o card pendente. A permissão sai na
// largura do pane em que vai ser desenhada.
async function requestDecision(kind: 'permissao' | 'pergunta', drawAt: Width): Promise<boolean> {
  await resetStub()
  writeFileSync(LIVE_SCREEN, kind === 'pergunta' ? QUESTION_SCREEN : permScreen(drawAt))
  await writePty(chatSession!.id, `${kind === 'permissao' ? PERM_LINE : QUESTION_LINE}\r`)
  return waitFor(`${kind} pendente`, () => pendingCard(kind), 25_000)
}
// Cada combinação parte do zero: o stub sai do menu e desenha a tela de novo. A
// permissão é desenhada já na largura medida; a pergunta, com o pane largo
// (DRAW), e só depois a janela vai para a largura medida. Estreitada, a tela larga
// quebra no reflow: o tick de atividade do main relê o espelho headless já
// redimensionado (session-activity.ts, tui-menu-watch.ts) e, quando o status muda, o
// Terminal relê o próprio buffer e o card some. É uma corrida com o tick, por isso o
// card que não sobrevive ganha uma segunda tentativa; sem ele, quem chamou pula os
// passos que dependem do card.
const decisionLog: Array<Record<string, unknown>> = []
async function prepareDecision(
  kind: 'permissao' | 'pergunta',
  W: Width,
  at: string,
): Promise<boolean> {
  const drawAt = kind === 'permissao' ? W : DRAW
  for (let attempt = 1; attempt <= 2; attempt++) {
    await setWin(drawAt.w, drawAt.h)
    const drawn = await requestDecision(kind, drawAt)
    let kept = drawn
    if (drawn && W.w !== drawAt.w) {
      await setWin(W.w, W.h)
      await sleep(1500)
      kept = await pendingCard(kind).catch(() => false)
    }
    const tela = kind === 'permissao' ? `${permCols(drawAt)} colunas` : 'larga'
    decisionLog.push({ at, kind, attempt, tela, drawn, kept })
    if (kept) return true
  }
  if (W.w !== DRAW.w) await setWin(W.w, W.h)
  notes.push(`${at}: ${kind} pendente não ficou na tela após 2 tentativas`)
  return false
}

// Medidas de tipografia e do card pendente, dentro do chat visível.
async function measureChat() {
  await shim()
  return chatRows().evaluate((rows) => {
    const fs = (el: Element | null | undefined) => (el ? getComputedStyle(el).fontSize : null)
    const prose = rows.querySelector('.chat-prose')
    const bubble = rows.querySelector('div.group.items-end > div')
    const root = rows.parentElement!
    const card = root.querySelector('[data-testid="permission-card"]') as HTMLElement | null
    let border: string | null = null
    let flag: string | null = null
    if (card) {
      border = getComputedStyle(card).borderTopColor
      const probe = document.createElement('div')
      probe.style.borderTopStyle = 'solid'
      probe.style.borderTopColor = 'var(--color-flag-attention-fill)'
      card.appendChild(probe)
      flag = getComputedStyle(probe).borderTopColor
      probe.remove()
    }
    return {
      prose: fs(prose),
      proseP: fs(prose?.querySelector('p')),
      bubble: fs(bubble),
      bubbleP: fs(bubble?.querySelector('p')),
      card: card ? { pending: card.getAttribute('data-pending'), border, flag } : null,
    }
  })
}
// Botões cortados num escopo: texto maior que a caixa ou caixa fora do escopo.
async function clippedButtons(scopes: Array<{ label: string; target: Locator }>) {
  const out: Array<Record<string, unknown>> = []
  for (const s of scopes) {
    if (!(await s.target.count())) {
      out.push({ escopo: s.label, erro: 'escopo ausente' })
      continue
    }
    await shim()
    const bad = await s.target.evaluate((scope) => {
      const sr = scope.getBoundingClientRect()
      return [...scope.querySelectorAll('button')]
        .filter((b) => (b as HTMLElement).offsetParent !== null)
        .map((b) => {
          const r = b.getBoundingClientRect()
          return {
            botao: (b.getAttribute('aria-label') ?? b.textContent ?? '').trim().slice(0, 30),
            sw: b.scrollWidth,
            cw: b.clientWidth,
            fora:
              r.left < sr.left - 1 ||
              r.right > sr.right + 1 ||
              r.top < sr.top - 1 ||
              r.bottom > sr.bottom + 1,
          }
        })
        .filter((x) => x.sw > x.cw + 1 || x.fora)
    })
    out.push(...bad.map((b) => ({ escopo: s.label, ...b })))
  }
  return out
}
const composerSurface = () =>
  visibleOne(page.locator('[data-composer-dock]')).locator('.material-floating').first()

// Falha de um passo vira nota e segue; quadro parado derruba a rodada.
const stepErrors: string[] = []
async function step(label: string, f: () => Promise<void>) {
  try {
    await f()
  } catch (e) {
    if (e instanceof NoFrames) throw e
    const msg = `${label}: ${(e as Error).message.split('\n')[0]}`
    stepErrors.push(msg)
    notes.push(`passo falhou: ${msg}`)
  }
}

let exitCode = 0
let sentSeen = 0
const focusRings: Array<Record<string, unknown>> = []
const mentions: Array<Record<string, unknown>> = []
const questionMeasures: Array<Record<string, unknown>> = []
try {
  await setWin(1600, 1000)
  await waitBoot()
  await requireFrames('boot')

  // Sessões: duas de fundo para o Pista e, por último (fica ativa), a do chat.
  const api = await spawn('demo-api')
  const web = await spawn('demo-web')
  chatSession = await spawn(CHAT_REPO)
  await setStatus(api, 'idle')
  await setStatus(web, 'busy')
  await closeOverlays(page)

  // O stub anexa no mesmo arquivo: ~/.claude/projects/<cwd com / e . trocados>/<id>.jsonl.
  const cc = chatSession.ccSessionId!
  const cwd =
    fake.readSessionFiles().find((f) => f.data.sessionId === cc)?.data.cwd ??
    join(SANDBOX, 'repos', CHAT_REPO)
  const projDir = join(fake.home, '.claude', 'projects', cwd.replace(/[/.]/g, '-'))
  notes.push(`pasta do transcript ${existsSync(projDir) ? 'já criada pelo stub' : 'criada aqui'}`)
  mkdirSync(projDir, { recursive: true })
  writeFileSync(join(projDir, `${cc}.jsonl`), sessionChatJsonl())
  const shown = await focusChat()
  check('chat-com-transcript', shown ? 'PASS' : 'FAIL', {
    marcador: SESSION_CHAT_MARKER,
    prompt: SESSION_CHAT_PROMPT,
  })
  if (!shown) throw new Error('o chat não mostrou o transcript semeado')

  for (const T of THEMES) {
    await page.evaluate((id) => (window as any).api.prefs.set('theme', { presetId: id }), T.id)
    await page.reload()
    await waitBoot()
    await requireFrames(`tema ${T.id}`)
    await sleep(1200)
    await setWin(1600, 1000)
    if (!(await focusChat())) throw new Error(`tema ${T.id}: chat não voltou após o reload`)
    // Abre o grupo de 3 uma vez por tema (o estado não sobrevive ao reload).
    await step(`${T.name} abrir grupo`, async () => {
      if ((await groupHeader().getAttribute('aria-expanded', { timeout: 5000 })) !== 'true')
        await groupHeader().click({ timeout: ACT })
      await sleep(400)
    })

    for (const W of WIDTHS) {
      await setWin(W.w, W.h)
      const sfx = `${T.name}-${W.tag}`
      await blur()
      await page.mouse.move(2, 2)

      // (a) conversa: topo da prosa; depois o bloco das ferramentas.
      await step(`${sfx} conversa`, async () => {
        await scrollChat('top')
        await shot(`${sfx}-conversa.png`)
        await center(toolRows().first())
        await shot(`${sfx}-ferramentas.png`)
      })
      // (c) respondidos do transcript: plano decidido (recolhido e aberto) e pergunta
      // respondida. Decidido, o plano é uma linha; o texto só aparece ao abrir.
      await step(`${sfx} respondidos`, async () => {
        const plan = chatRows().getByTestId('plan-decided').first()
        await center(plan)
        if ((await plan.getAttribute('aria-expanded', { timeout: 3000 })) === 'true')
          await plan.click({ timeout: ACT })
        await sleep(300)
        await shot(`${sfx}-plano-respondido.png`)
        await plan.click({ timeout: ACT })
        await sleep(400)
        await plan.evaluate((el) => el.scrollIntoView({ block: 'start' }))
        await sleep(300)
        await shot(`${sfx}-plano-aberto.png`)
        await plan.click({ timeout: ACT })
        await sleep(300)
        await center(chatRows().getByText('Pergunta respondida').first())
        await shot(`${sfx}-pergunta-respondida.png`)
      })
      // (b) permissão pendente, no fim da conversa, desenhada nesta combinação.
      await step(`${sfx} permissão pendente`, async () => {
        if (!(await prepareDecision('permissao', W, sfx))) throw new Error('sem card pendente')
        await scrollChat('bottom')
        await shot(`${sfx}-permissao-pendente.png`)
        measures.push({
          at: sfx,
          ...(await measureChat()),
          cortados: await clippedButtons([{ label: 'card', target: permCard() }]),
        })
      })
      // (d) hover numa linha de ferramenta e num botão do card.
      await step(`${sfx} hover`, async () => {
        const row = toolRows().first()
        await center(row)
        await row.hover({ timeout: 3000 })
        await sleep(400)
        await shot(`${sfx}-hover-ferramenta.png`, await clipAround(row, 48, W))
        await scrollChat('bottom')
        if (!(await pendingCard('permissao').catch(() => false))) {
          notes.push(`${sfx} hover-botao pulado: sem card pendente`)
          return
        }
        const approve = permCard().getByTestId('permission-approve')
        await approve.hover({ timeout: 3000 })
        await sleep(400)
        await shot(`${sfx}-hover-botao.png`, await clipAround(permCard(), 24, W))
        await page.mouse.move(2, 2)
      })
      // (e) foco de teclado: foco no card e Tab até o primeiro botão.
      await step(`${sfx} foco`, async () => {
        await scrollChat('bottom')
        if (!(await pendingCard('permissao').catch(() => false))) {
          notes.push(`${sfx} foco-teclado pulado: sem card pendente`)
          return
        }
        await permCard().evaluate((el) => (el as HTMLElement).focus(), undefined, {
          timeout: 3000,
        })
        await page.keyboard.press('Tab')
        await sleep(300)
        await shim()
        const fr = await permCard().evaluate(
          (card) => {
            const a = document.activeElement as HTMLElement | null
            const cs = a ? getComputedStyle(a) : null
            return {
              dentroDoCard: !!a && card.contains(a) && a !== card,
              tag: a?.tagName ?? null,
              texto: (a?.textContent ?? '').trim().slice(0, 30),
              focusVisible: !!a?.matches(':focus-visible'),
              outlineStyle: cs?.outlineStyle ?? null,
              outlineWidth: cs?.outlineWidth ?? null,
              outlineColor: cs?.outlineColor ?? null,
            }
          },
          undefined,
          { timeout: 3000 },
        )
        focusRings.push({ at: sfx, ...fr })
        await shot(`${sfx}-foco-teclado.png`, await clipAround(permCard(), 24, W))
        await blur()
      })
      // (f) composer com o menu de menção aberto.
      await step(`${sfx} menção`, async () => {
        const c = composer()
        await c.click({ timeout: ACT })
        await page.keyboard.type('@')
        const menu = visibleOne(page.getByTestId('mention-menu'))
        const open = await waitFor(`menção ${sfx}`, async () => (await menu.count()) > 0, 8000)
        await sleep(400)
        const rowsShown = open ? (await menu.innerText()).split('\n').slice(0, 6) : []
        // O menu é portal no body, sobre o transcript: tem de caber na janela.
        const naJanela = open
          ? await menu.evaluate((el) => {
              const r = el.getBoundingClientRect()
              return (
                r.left >= -1 &&
                r.top >= -1 &&
                r.right <= window.innerWidth + 1 &&
                r.bottom <= window.innerHeight + 1
              )
            })
          : null
        await shot(`${sfx}-mencao.png`)
        mentions.push({
          at: sfx,
          open,
          naJanela,
          linhas: rowsShown,
          cortados: await clippedButtons([{ label: 'composer', target: composerSurface() }]),
        })
        await page.keyboard.press('Escape')
        await c.fill('')
        await blur()
      })
      // (g)/(h) Pista recolhido e expandido sobre o composer.
      await step(`${sfx} pista`, async () => {
        await ensurePista(false)
        await shot(`${sfx}-pista-recolhido.png`)
        await ensurePista(true)
        await sleep(400)
        await shot(`${sfx}-pista-expandido.png`)
        const last = measures.find((m) => m.at === sfx)
        if (last) last.pista = await pistaLayout(page)
        await ensurePista(false)
      })
    }

    // Permissão respondida pelo card: "Enviado" enquanto o stub segura a tela.
    await step(`${T.name} permissão enviada`, async () => {
      if (!(await prepareDecision('permissao', DRAW, `${T.name}-enviada`)))
        throw new Error('sem card pendente')
      await scrollChat('bottom')
      await permCard().getByTestId('permission-approve').click({ timeout: ACT })
      const sent = visibleOne(page.getByTestId('permission-sent'))
      if (await waitFor(`enviado ${T.name}`, async () => (await sent.count()) > 0, 2500)) {
        sentSeen++
        const W = WIDTHS[WIDTHS.length - 1]
        await shot(`${T.name}-${W.tag}-permissao-enviada.png`, await clipAround(sent, 24, W))
      }
      await waitFor('stub ocioso após aprovar', async () => (await chatStatus()) === 'idle', 15_000)
    })

    // Pergunta pendente (tela do 2.1.317, estreitada), desenhada em cada largura.
    for (const W of WIDTHS) {
      const at = `${T.name}-${W.tag}`
      await step(`${at} pergunta pendente`, async () => {
        const ok = await prepareDecision('pergunta', W, at)
        await scrollChat('bottom')
        const card = questionCard()
        const present = (await card.count()) > 0
        if (present) await shot(`${at}-pergunta-pendente.png`)
        questionMeasures.push({
          at,
          pedido: ok,
          present,
          pending: present ? await card.getAttribute('data-pending', { timeout: 3000 }) : null,
          ...(present
            ? await card.evaluate(
                (el) => {
                  const probe = document.createElement('div')
                  probe.style.borderTopStyle = 'solid'
                  probe.style.borderTopColor = 'var(--color-flag-attention-fill)'
                  el.appendChild(probe)
                  const flag = getComputedStyle(probe).borderTopColor
                  probe.remove()
                  return { border: getComputedStyle(el).borderTopColor, flag }
                },
                undefined,
                { timeout: 3000 },
              )
            : {}),
          cortados: present ? await clippedButtons([{ label: 'pergunta', target: card }]) : [],
        })
      })
    }
    await step(`${T.name} sair da pergunta`, resetStub)
  }
  await closeOverlays(page).catch(() => {})
} catch (e) {
  const err = e as Error
  notes.push(
    `${err instanceof NoFrames ? 'RODADA INVÁLIDA' : 'erro'}: ${err.message.split('\n')[0]}`,
  )
  exitCode = err instanceof NoFrames ? 3 : 1
}

await closeApp(app)

// ---------------- checks ----------------
const names = new Set(files.map((f) => f.name))
const expected: string[] = []
for (const T of THEMES)
  for (const W of WIDTHS)
    for (const s of [
      'conversa',
      'ferramentas',
      'plano-respondido',
      'plano-aberto',
      'pergunta-respondida',
      'permissao-pendente',
      'hover-ferramenta',
      'hover-botao',
      'foco-teclado',
      'mencao',
      'pista-recolhido',
      'pista-expandido',
      'pergunta-pendente',
    ])
      expected.push(`${T.name}-${W.tag}-${s}.png`)
const missing = expected.filter((n) => !names.has(n))
check('rodada', exitCode === 0 && stepErrors.length === 0 ? 'PASS' : 'FAIL', {
  exitCode,
  passosComErro: stepErrors.slice(0, 10),
  temas: THEMES.map((t) => t.id),
})
check('capturas-completas', missing.length === 0 ? 'PASS' : 'FAIL', {
  esperadas: expected.length,
  geradas: files.length,
  faltando: missing.slice(0, 20),
})
const M = measures as any[]
const fontBad = M.filter((m) => m.prose !== '15px' || m.proseP !== '15px').map((m) => m.at)
check('fonte-prosa-15px', M.length > 0 && fontBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: fontBad,
  medidas: M.map((m) => `${m.at}: prosa=${m.prose} p=${m.proseP}`),
})
const bubbleBad = M.filter((m) => m.bubble !== '15px').map((m) => m.at)
check('fonte-balao-15px', M.length > 0 && bubbleBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: bubbleBad,
  medidas: M.map((m) => `${m.at}: balão=${m.bubble} p=${m.bubbleP}`),
})
const cardBad = M.filter(
  (m) => !m.card || m.card.pending !== 'true' || !m.card.flag || m.card.border !== m.card.flag,
).map((m) => ({ at: m.at, card: m.card }))
check('card-pendente-borda-atencao', M.length > 0 && cardBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: cardBad,
})
const Q = questionMeasures as any[]
const qBad = Q.filter((q) => !q.present || q.pending !== 'true' || q.border !== q.flag)
check('pergunta-pendente', Q.length > 0 && qBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: qBad,
  medidas: Q,
})
const ringBad = focusRings.filter(
  (f) =>
    !f.dentroDoCard ||
    !f.focusVisible ||
    f.outlineStyle === 'none' ||
    !(parseFloat(String(f.outlineWidth)) > 0),
)
check('anel-de-foco', focusRings.length > 0 && ringBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: ringBad,
  medidas: focusRings,
})
const clipped = [
  ...M.flatMap((m) => m.cortados ?? []),
  ...Q.flatMap((q) => q.cortados ?? []),
  ...mentions.flatMap((m: any) => m.cortados ?? []),
]
check(
  'botoes-nao-cortados',
  M.length > 0 && mentions.length > 0 && clipped.length === 0 ? 'PASS' : 'FAIL',
  { problemas: clipped.slice(0, 10) },
)
const mentionBad = mentions.filter((m) => !m.open || m.naJanela === false).map((m) => m.at)
check('menu-mencao', mentions.length > 0 && mentionBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: mentionBad,
  linhas: mentions[0]?.linhas ?? null,
})
check('permissao-enviada', sentSeen === THEMES.length ? 'PASS' : sentSeen ? 'FAIL' : 'N-A', {
  vistos: sentSeen,
  stubSeguraTela: answerDelayed,
})
const consoleOthers = consoleErrors.filter((t) => !/dockview: failed to deserialize layout/.test(t))
check('console', consoleOthers.length === 0 ? 'PASS' : 'FAIL', {
  total: consoleErrors.length,
  outros: consoleOthers.slice(0, 10),
})
const rows = Object.entries(checks)
const summary = {
  pass: rows.filter(([, v]) => v.status === 'PASS').length,
  fail: rows.filter(([, v]) => v.status === 'FAIL').length,
  na: rows.filter(([, v]) => v.status === 'N-A').length,
  falhas: rows.filter(([, v]) => v.status === 'FAIL').map(([k]) => k),
}
writeFileSync(
  join(OUT, 'summary.json'),
  JSON.stringify(
    {
      summary,
      checks,
      files,
      notes,
      consoleErrors,
      measures,
      focusRings,
      mentions,
      questionMeasures,
      decisionLog,
    },
    null,
    2,
  ),
)
rmSync(SANDBOX, { recursive: true, force: true })
for (const n of notes) say(`nota ${n}`)
say(`arquivos: ${files.length}`)
say(`RESUMO: ${summary.pass} PASS · ${summary.fail} FAIL · ${summary.na} N-A`)
for (const [k, v] of rows) say(`  ${v.status.padEnd(4)} ${k}`)
say(`resumo: ${join(OUT, 'summary.json')}`)
process.exit(exitCode)
