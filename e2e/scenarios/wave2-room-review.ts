// Capturas para a revisão de design da Room redesenhada (Wave 2, 43ba9e8..d35a050):
// Room inteira com o cartão "Sua vez" aberto nos cinco temas,
// a 900 px e na largura cheia; close do cartão; menu "…" aberto; tile da
// mãe com o disclosure "anteriores" fechado e aberto; anel de foco por TECLADO nos
// 3 contêineres da Room e no gatilho "…" do cartão aberto (tema escuro); Pista
// expandido com a Room ao fundo. A 900 px, fila, filhas e mãe não podem se cobrir.
//
// Perfil LIMPO, como o wave2-design-review: um boot de bootstrap cria o app.db num
// userData vazio no tmpdir; depois o cenário semeia só dados fictícios (projeto
// "Demo", 3 repos descartáveis, 1 feature) e o stub da Room (driver/room-stub) num
// HOME fake. A mãe sobe pelo room:start-mother real (room-mothers.ts); as filhas
// pelo session_handoff do MCP do próprio app; a pergunta e o pedido tipado pelo
// handoff_ask das filhas (typed-requests.ts); o session_menu é a captura real do
// menu de permissão (PEDE-PERMISSAO no stub). Nenhuma cópia do perfil real.
//
// Rodar (com out/ buildado e nativos na ABI do Electron), sem pipe na saída:
//   npx tsx e2e/scenarios/wave2-room-review.ts > .cm-drive/wave2-room-review.log 2>&1
// Saída: .cm-drive/screenshots/wave2-room-review/*.png + notes.json
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Locator } from 'playwright'
import { cleanCopy, closeOverlays, mcpAs } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { queryDb } from '../driver/inspect'
import { REPO_ROOT, launchApp, writeCopyPrefs } from '../driver/launch'
import { roomStubLogs, writeRoomClaudeStub } from '../driver/room-stub'
import { CHILD_HIBERNATE_AFTER_MIN_PREF, HIBERNATE_AFTER_MIN_PREF } from '../../shared/hibernate'

const RUN_ID = Date.now()
const OUT = join(REPO_ROOT, '.cm-drive', 'screenshots', 'wave2-room-review')
const SANDBOX = join(tmpdir(), `w2-room-${RUN_ID}`)
const UD = join(SANDBOX, 'userdata')
mkdirSync(OUT, { recursive: true })
mkdirSync(UD, { recursive: true })
// Ids de src/lib/themes.ts (PRESETS) e o nome curto dos arquivos (os do wave2-design-review).
const THEMES = [
  { id: 'slate', name: 'vacuo' },
  { id: 'forest', name: 'sinal' },
  { id: 'ocean', name: 'gelo' },
  { id: 'ember', name: 'papaia' },
  { id: 'paper', name: 'claro' },
] as const
const DARK = THEMES[0]
const WIDTHS = [
  { tag: '900', w: 900, h: 1000 },
  { tag: 'cheia', w: 1600, h: 1000 },
] as const
const FULL = WIDTHS[1]
const ACT = 8000
const PERMISSION_FIXTURE = join(
  REPO_ROOT,
  'shared/tui/__fixtures__/claude-2.1.286-permission-bash.ansi',
)
const DECISION_Q = 'Qual token uso na borda do cartão Sua vez?'
const DECISION_MATCH = 'Qual token uso na borda'

type HostKind = 'tile-menu' | 'tile-composer' | 'mother-host' | 'queue-menu'
const FOCUS_FILES: Record<HostKind, string> = {
  'tile-menu': `foco-tile-menu-${DARK.name}.png`,
  'tile-composer': `foco-tile-composer-${DARK.name}.png`,
  'mother-host': `foco-mae-terminal-${DARK.name}.png`,
  'queue-menu': `foco-fila-menu-${DARK.name}.png`,
}

const notes: string[] = []
const files: Array<{ name: string; w: number; h: number }> = []
const focusNotes: Array<Record<string, unknown>> = []
const seed: Record<string, unknown> = {}
const say = (m: string) => console.log(`[rr] ${m}`)
type Status = 'PASS' | 'FAIL' | 'N-A'
const checks: Record<string, { status: Status; evidence: unknown }> = {}
const check = (k: string, status: Status, evidence: unknown) => {
  checks[k] = { status, evidence }
  say(`${status} ${k} ${JSON.stringify(evidence).slice(0, 400)}`)
}

// ---------------- sandbox ----------------
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' })
const REPOS = ['room-mae', 'room-filha-a', 'room-filha-b']
for (const r of REPOS) {
  const d = join(SANDBOX, 'repos', r)
  mkdirSync(d, { recursive: true })
  git(d, 'init', '-q')
  writeFileSync(join(d, 'README.md'), 'x\n')
  git(d, 'add', '.')
  git(d, 'commit', '-qm', 'init')
}
const fake = createFakeHome({ parentDir: SANDBOX })
const roomStub = writeRoomClaudeStub(fake, PERMISSION_FIXTURE)
// O log de uma sessão do stub: o argv da 1ª linha traz --session-id <ccSessionId>.
const logOf = (cc: string) =>
  roomStubLogs(fake)
    .filter((l) => l.text.split('\n')[0].includes(cc))
    .map((l) => l.text)
    .join('\n')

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
  // Perfil novo abre com a intro por cima do primeiro uso: pular antes de ler o input.
  await boot.page
    .locator('.spl-skip')
    .click({ timeout: 8000 })
    .catch(() => {})
  await boot.page.screenshot({ path: join(OUT, '_bootstrap.png') }).catch(() => {})
  // Primeiro uso: a pasta-raiz sugerida fica dentro do HOME fake (tmpdir).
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
const preexisting = await queryDb<{ n: number }>(
  UD,
  `SELECT (SELECT COUNT(*) FROM projects) + (SELECT COUNT(*) FROM features) + (SELECT COUNT(*) FROM handoffs) AS n`,
)
notes.push(`linhas de projeto/feature/handoff no perfil recém-criado: ${preexisting[0]?.n}`)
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
function record(name: string) {
  const s = pngSize(join(OUT, name))
  files.push({ name, ...s })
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
  const n = await frames()
  if (n === 0) throw new NoFrames(`sem quadros em ${where}`)
}
type Clip = { x: number; y: number; width: number; height: number }
async function shot(name: string, opts: { clip?: Clip } = {}) {
  try {
    await page.screenshot({ path: join(OUT, name), timeout: 10_000, ...opts })
    record(name)
  } catch (e) {
    notes.push(`screenshot ${name} falhou: ${(e as Error).message.split('\n')[0]}`)
    await requireFrames(`screenshot ${name}`)
  }
}
// Close de um elemento (Playwright rola até ele e recorta a caixa dele).
async function shotOf(name: string, target: Locator) {
  try {
    await target.screenshot({ path: join(OUT, name), timeout: 10_000 })
    record(name)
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
// Recorte que cobre todas as caixas, com folga, preso à janela.
async function clipAround(boxes: Clip[], pad = 16): Promise<Clip | undefined> {
  const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
  const x = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x)) - pad))
  const y = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y)) - pad))
  const right = Math.min(vp.w, Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + pad))
  const bottom = Math.min(vp.h, Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + pad))
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined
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
async function waitBoot() {
  await rail('projects').waitFor({ state: 'visible', timeout: 30_000 })
  await page
    .locator('.spl-skip')
    .click({ timeout: 2500 })
    .catch(() => {})
  await shim()
}
const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
// Tira o ponteiro de cima de qualquer coisa com hover antes do print.
const parkMouse = () => page.mouse.move(1, 1)

// O dock do Pista visível (pode haver um por contexto).
const dock = page.locator('[data-testid="pista-dock"]:visible').first()
async function ensurePista(want: boolean): Promise<boolean> {
  if ((await dock.count()) === 0) {
    notes.push('pista-dock não está na tela')
    return false
  }
  if (((await dock.getAttribute('data-expanded')) === 'true') !== want) {
    await page.locator('[data-testid="pista-toggle"]:visible').first().click({ timeout: ACT })
    await sleep(600)
  }
  return ((await dock.getAttribute('data-expanded')) === 'true') === want
}

type Live = { id: string; ccSessionId: string | null; status: string; repo: { id: string } | null }
const live = () =>
  page.evaluate(() => (window as any).api.sessions.listLiveGlobal()) as Promise<Live[]>
type AttnRow = { kind: string; sessionId: string | null; severity: string }
const attention = () =>
  page.evaluate(() => (window as any).api.attention.list()) as Promise<AttnRow[]>

// ---------------- Room: navegação ----------------
let MOTHER = ''
const allMothers = page.getByTestId('all-mothers')
const tileOf = (id: string) => page.locator(`[data-testid="mother-tile"][data-tile="${id}"]`)
const room = page.getByTestId('feature-room')
const motherPane = page.getByTestId('room-mother')
const openCard = page.getByTestId('room-queue-open')

// rail-room sempre abre "Todas as mães" (openRoomFromNav).
async function openAllMothers(): Promise<boolean> {
  await closeOverlays(page)
  await rail('room').click({ timeout: ACT })
  return waitFor('Todas as mães', () => allMothers.isVisible(), 15_000)
}
// Todas as mães → tile da mãe → sala da feature, com a mãe em Chat.
async function openRoom(): Promise<boolean> {
  if (!(await openAllMothers())) return false
  const t = tileOf(MOTHER)
  if (!(await waitFor('tile da mãe', () => t.isVisible(), 20_000))) return false
  await t.getByTestId('mother-tile-open').click({ timeout: ACT })
  if (!(await waitFor('Room aberta', () => room.isVisible(), 15_000))) return false
  await waitFor('mãe no centro', () => motherPane.isVisible(), 20_000)
  if ((await motherPane.getAttribute('data-mode').catch(() => null)) === 'terminal') {
    await page.getByTestId('room-mother-mode-chat').click({ timeout: ACT })
    await sleep(500)
  }
  const ok = await waitFor('cartão Sua vez', () => openCard.isVisible(), 20_000)
  await sleep(900) // animate-sheet-in do item aberto
  return ok
}
const openKind = () =>
  page
    .locator('[data-testid="room-queue-row"]')
    .filter({ has: openCard })
    .first()
    .getAttribute('data-kind', { timeout: 3000 })
    .catch(() => null)
// Abre na fila o item do kind pedido (e com o texto, se dado): clica nas linhas
// fechadas desse kind até o aberto ser o certo.
async function openQueueItem(kind: string, match?: string): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    const k = await openKind()
    const txt = await openCard.innerText().catch(() => '')
    if (k === kind && (!match || txt.includes(match))) return true
    const rows = page.locator(
      `[data-testid="room-queue-row"][data-kind="${kind}"] button[aria-expanded="false"]`,
    )
    if ((await rows.count()) === 0) return false
    await rows.nth(0).click({ timeout: ACT })
    await sleep(700)
  }
  return false
}

// ---------------- semeadura ----------------
type Mcp = Awaited<ReturnType<typeof mcpAs>>
async function mcpCall(client: Mcp, tool: string, args: Record<string, unknown>): Promise<any> {
  try {
    return await client.call(tool, args)
  } catch (e) {
    notes.push(`${tool} falhou: ${(e as Error).message.split('\n')[0]}`)
    return null
  }
}
async function spawnChild(
  asMother: Mcp,
  repo: string,
  task: string,
): Promise<{ handoffId: string; sessionId: string } | null> {
  const res = await mcpCall(asMother, 'session_handoff', {
    targetRepo: repo,
    fromRepo: 'room-mae',
    task,
    mode: 'plan',
    featureId: seed.featureId,
    force: true,
    forceReason: 'captura de design',
  })
  const handoffId: string | undefined = res?.handoffId
  if (!handoffId) {
    notes.push(`session_handoff ${repo} sem handoffId: ${JSON.stringify(res).slice(0, 160)}`)
    return null
  }
  let sid = ''
  const ok = await waitFor(
    `filha ${repo} viva`,
    async () => {
      const hs = (await page.evaluate(() => (window as any).api.handoffs.list())) as Array<{
        id: string
        childSessionId: string | null
      }>
      sid = hs.find((h) => h.id === handoffId)?.childSessionId ?? ''
      return !!sid && (await live()).some((s) => s.id === sid && !!s.ccSessionId)
    },
    30_000,
  )
  return ok ? { handoffId, sessionId: sid } : null
}

// ---------------- estreito: pilha sem sobreposição ----------------
// Na tomada de 900 px fila, filhas e mãe empilham no fluxo; nenhum par pode se
// cobrir (tolerância de 1 px nas duas direções).
const NARROW_PARTS = ['room-queue', 'room-children', 'room-mother'] as const
type NarrowPart = (typeof NARROW_PARTS)[number]
const narrowRects: Record<string, Record<NarrowPart, Clip | null>> = {}
async function measureNarrow(themeName: string) {
  await shim()
  narrowRects[themeName] = await page.evaluate(
    (ids) =>
      Object.fromEntries(
        ids.map((id) => {
          const r = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect()
          return [id, r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null]
        }),
      ) as Record<NarrowPart, Clip | null>,
    [...NARROW_PARTS],
  )
  notes.push(`estreito ${themeName}: ${JSON.stringify(narrowRects[themeName])}`)
}
const overlaps = (a: Clip, b: Clip) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 &&
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1

// ---------------- anel de foco ----------------
// Identifica as regiões por estrutura, independente de quem pinta o foco.
// O tile tem anel próprio. Na mãe, Tab no textarea vai para a TUI e
// o anel é da superfície do composer (:focus-within), não do textarea.
async function focusState() {
  await shim()
  return page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null
    const host = a?.closest<HTMLElement>(
      '[data-testid="mother-tile-menu"], [data-tile-composer], [data-testid="room-mother"] > div, [data-testid="room-queue-open"]',
    )
    let inside: string | null = null
    if (host) {
      if (host.getAttribute('data-testid') === 'mother-tile-menu') inside = 'tile-menu'
      else if (host.hasAttribute('data-tile-composer')) inside = 'tile-composer'
      else if (host.closest('[data-testid="room-mother"]')) inside = 'mother-host'
      else if (host.closest('[data-testid="room-queue-open"]')) inside = 'queue-menu'
    }
    const field = inside === 'mother-host' && a instanceof HTMLTextAreaElement
    const ring = field ? a.closest('[class~="group/composer"]:focus-within') : a
    const cs = ring ? getComputedStyle(ring) : null
    const r = host?.getBoundingClientRect()
    const card = a?.closest('[data-testid="room-queue-open"]')?.getBoundingClientRect()
    return {
      inside,
      onQueueMore: !!a?.matches('[data-testid="room-queue-open"] [data-testid$="-more"]'),
      tagName: a?.tagName ?? null,
      testid: a?.getAttribute('data-testid') ?? null,
      ariaLabel: a?.getAttribute('aria-label') ?? null,
      text: (a?.textContent ?? '').trim().slice(0, 40),
      focusVisible: !!a?.matches(':focus-visible'),
      hasFocus: document.hasFocus(),
      ringTarget: field ? 'composer' : 'control',
      duplicateOutline: field && getComputedStyle(a).outlineStyle !== 'none',
      outlineStyle: cs?.outlineStyle ?? null,
      outlineColor: cs?.outlineColor ?? null,
      outlineWidth: cs?.outlineWidth ?? null,
      outlineOffset: cs?.outlineOffset ?? null,
      hostRect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
      cardRect: card ? { x: card.x, y: card.y, width: card.width, height: card.height } : null,
    }
  })
}
type FocusState = Awaited<ReturnType<typeof focusState>>
// Quando o Tab "chegou". Nos contêineres da Room, o foco dentro do host. Na
// fila, o próprio gatilho "…" do cartão aberto: o MenuBody do session_menu semeado
// não tem tela ao vivo, então não tem focável.
const arrived = (kind: HostKind, s: FocusState) =>
  kind === 'queue-menu' ? s.onQueueMore : s.inside === kind
const shotRect = (kind: HostKind, s: FocusState) =>
  kind === 'queue-menu' ? s.cardRect : s.hostRect
// Foco programático num elemento anterior e Tab (teclado de verdade, para o
// :focus-visible) até cair dentro do contêiner pedido.
async function tabInto(kind: HostKind, start: Locator, max: number) {
  await start.focus({ timeout: ACT })
  let last: FocusState | null = null
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press('Tab')
    await sleep(150)
    last = await focusState()
    if (arrived(kind, last)) return { tabs: i, state: last, last }
  }
  return { tabs: max, state: null, last }
}
// Devolve o registro do foco quando o Tab chegou (o passo seguinte anexa nele).
async function focusShot(
  kind: HostKind,
  start: Locator | null,
  why: string | null,
  max = 20,
): Promise<Record<string, unknown> | null> {
  const name = FOCUS_FILES[kind]
  if (!start || why) {
    focusNotes.push({ container: kind, file: null, motivo: why ?? 'sem elemento de partida' })
    say(`foco ${kind}: não montado (${why})`)
    return null
  }
  let r: Awaited<ReturnType<typeof tabInto>>
  try {
    r = await tabInto(kind, start, max)
  } catch (e) {
    focusNotes.push({
      container: kind,
      file: null,
      motivo: `erro no Tab: ${(e as Error).message.split('\n')[0]}`,
    })
    return null
  }
  if (!r.state) {
    focusNotes.push({
      container: kind,
      file: null,
      motivo: `Tab não chegou ao contêiner em ${max} teclas`,
      ultimoFoco: r.last,
    })
    say(`foco ${kind}: Tab não chegou (${JSON.stringify(r.last).slice(0, 200)})`)
    return null
  }
  await sleep(250)
  const f = r.state
  // Registro ANTES do print: elemento focado + contorno computado.
  const note: Record<string, unknown> = {
    container: kind,
    file: name,
    tabs: r.tabs,
    elemento: { tagName: f.tagName, testid: f.testid, ariaLabel: f.ariaLabel, text: f.text },
    focusVisible: f.focusVisible,
    hasFocus: f.hasFocus,
    ringTarget: f.ringTarget,
    duplicateOutline: f.duplicateOutline,
    outlineStyle: f.outlineStyle,
    outlineColor: f.outlineColor,
    outlineWidth: f.outlineWidth,
    outlineOffset: f.outlineOffset,
    hostRect: f.hostRect,
    cardRect: f.cardRect,
  }
  focusNotes.push(note)
  say(
    `foco ${kind}: ${f.tagName} testid=${f.testid} aria=${f.ariaLabel} visible=${f.focusVisible} outline=${f.outlineStyle} ${f.outlineWidth} ${f.outlineColor}`,
  )
  const rect = shotRect(kind, f)
  const clip = rect ? await clipAround([rect], 24) : undefined
  await shot(name, clip ? { clip } : {})
  return note
}

// Com o foco no gatilho "…": Enter abre "Mais ações" e o Popover leva o foco para
// dentro do painel. Anexa a evidência ao registro do queue-menu.
async function queueMenuEnter(note: Record<string, unknown>) {
  await page.keyboard.press('Enter')
  const pop = page.getByRole('dialog', { name: 'Mais ações' })
  const opened = await waitFor('queue-menu: Mais ações pelo Enter', () => pop.isVisible(), 5000)
  await sleep(250)
  const inside =
    opened && (await pop.evaluate((d) => d.contains(document.activeElement)).catch(() => false))
  const f = await focusState()
  note.enter = {
    menuAberto: opened,
    focoDentro: inside,
    elemento: { tagName: f.tagName, testid: f.testid, ariaLabel: f.ariaLabel, text: f.text },
    focusVisible: f.focusVisible,
  }
  say(`foco queue-menu após Enter: aberto=${opened} dentro=${inside} ${f.tagName} ${f.text}`)
  if (opened) {
    await page.keyboard.press('Escape')
    await sleep(300)
  }
}

// Os 4 contêineres, no tema escuro, largura cheia.
async function focusRings() {
  await setWin(FULL.w, FULL.h)
  if (!(await page.evaluate(() => document.hasFocus()))) {
    // Sem foco de janela o Chromium não pinta :focus; uma subida só, não vigia.
    notes.push('foco: janela sem foco antes dos anéis; raiseOnce de novo')
    await raiseOnce(app)
    await sleep(500)
  }
  // 1 e 2: no tile da mãe (Todas as mães).
  if (await openAllMothers()) {
    const t = tileOf(MOTHER)
    await waitFor('tile da mãe (foco)', () => t.isVisible(), 15_000)
    const hasMenu = (await t.getByTestId('mother-tile-menu').count()) > 0
    await focusShot(
      'tile-menu',
      t.getByTestId('mother-tile-open'),
      hasMenu
        ? null
        : 'a mãe não tem session_menu (ownMenuWhy null): mother-tile-menu não renderiza',
    )
    await blur()
    const hasComposer = (await t.locator('[data-tile-composer]').count()) > 0
    await focusShot(
      'tile-composer',
      t.getByTestId('mother-tile-open'),
      hasComposer ? null : '[data-tile-composer] ausente no tile',
      30,
    )
    await blur()
  } else {
    for (const k of ['tile-menu', 'tile-composer'] as const)
      focusNotes.push({ container: k, file: null, motivo: 'Todas as mães não abriu' })
  }
  // 3 e 4: na sala.
  if (await openRoom()) {
    await focusShot(
      'mother-host',
      page.getByTestId('room-mother-mode-terminal'),
      (await motherPane.count()) ? null : 'sem room-mother na sala',
    )
    await blur()
    // O "…" existe em todo cartão; o session_menu é o preferido, não o requisito.
    const menuOpen = await openQueueItem('session_menu')
    const hasCard = (await openCard.count()) > 0
    if (hasCard && !menuOpen) notes.push(`queue-menu: sem session_menu, cartão ${await openKind()}`)
    const note = await focusShot(
      'queue-menu',
      hasCard ? openCard.locator('[id^="room-item-"]').first() : null,
      hasCard ? null : 'sem cartão aberto na fila da Room',
    )
    if (note) await queueMenuEnter(note)
    await blur()
  } else {
    for (const k of ['mother-host', 'queue-menu'] as const)
      focusNotes.push({ container: k, file: null, motivo: 'a sala não abriu' })
  }
}

// Menu "…" do cartão aberto (room-request-more no pedido, room-item-more nos
// outros); o popover vai para um portal no body (role=dialog "Mais ações").
async function moreMenuShot(name: string) {
  const triggers: Array<[string, Locator, boolean]> = [
    ['room-request-more (cartão)', openCard.getByTestId('room-request-more'), true],
    ['room-item-more (cartão)', openCard.getByTestId('room-item-more'), true],
    ['room-request-more', page.getByTestId('room-request-more').first(), false],
    ['room-item-more', page.getByTestId('room-item-more').first(), false],
  ]
  let used: [string, Locator, boolean] | null = null
  for (const t of triggers) {
    if ((await t[1].count()) && (await t[1].isEnabled().catch(() => false))) {
      used = t
      break
    }
  }
  if (!used) {
    notes.push(`${name}: nenhum trigger "…" habilitado na Room`)
    return
  }
  await used[1].click({ timeout: ACT })
  const pop = page.getByRole('dialog', { name: 'Mais ações' })
  if (!(await waitFor(`${name}: popover Mais ações`, () => pop.isVisible(), 5000))) {
    await page.keyboard.press('Escape')
    return
  }
  await parkMouse()
  await sleep(350)
  const boxes = [await boxOf(pop), await boxOf(used[2] ? openCard : used[1])]
  const clip = await clipAround(boxes, 16)
  const rows = await pop
    .getByRole('button')
    .allInnerTexts()
    .catch(() => [] as string[])
  notes.push(`${name}: trigger ${used[0]}, itens ${JSON.stringify(rows)}`)
  await shot(name, clip ? { clip } : {})
  await page.keyboard.press('Escape')
  await sleep(300)
  await blur()
}

// Tile da mãe com o disclosure "anteriores" fechado e aberto.
async function tileShots(themeName: string) {
  if (!(await openAllMothers())) return
  const t = tileOf(MOTHER)
  await waitFor('tile visível', () => t.isVisible(), 15_000)
  const earlier = t.getByTestId('mother-tile-earlier')
  if (!(await waitFor('disclosure anteriores', async () => (await earlier.count()) > 0, 20_000))) {
    notes.push(`tile ${themeName}: sem mother-tile-earlier (cauda com < 2 mensagens)`)
    return
  }
  const isOpen = () => earlier.evaluate((d) => (d as HTMLDetailsElement).open)
  if (await isOpen()) {
    await earlier.locator('summary').click({ timeout: ACT })
    await sleep(300)
  }
  await parkMouse()
  await blur()
  await sleep(400)
  await shotOf(`tile-anteriores-fechado-${themeName}.png`, t)
  await earlier.locator('summary').click({ timeout: ACT })
  await waitFor('disclosure aberto', isOpen, 3000)
  await parkMouse()
  await blur()
  await sleep(400)
  await shotOf(`tile-anteriores-aberto-${themeName}.png`, t)
  const summary = (await earlier.locator('summary').innerText()).trim()
  const msgs = await t.locator('[data-msg]').count()
  notes.push(`tile ${themeName}: "${summary}" · ${msgs} mensagens no DOM`)
  await earlier.locator('summary').click({ timeout: ACT })
  await sleep(300)
}

let exitCode = 0
try {
  await setWin(FULL.w, FULL.h)
  await waitBoot()
  await requireFrames('boot')

  // Feature com os 3 repos (IPC real, como o room-mother).
  const featureId = (await page.evaluate(async (repos) => {
    const api = (window as any).api
    const f = await api.features.create({
      projectId: 'demo',
      title: 'Revisão da Room',
      objective: 'Levar a Room redesenhada à revisão de design',
      repos: repos.map((repoId: string) => ({ repoId, branch: null, worktreePath: null })),
    })
    return f.id as string
  }, REPOS)) as string
  seed.featureId = featureId

  // Mãe pelo room:start-mother real (room-mothers).
  const started = (await page.evaluate((i) => (window as any).api.room.startMother(i), {
    featureId,
    repoId: 'room-mae',
    purpose: 'Coordenar a revisão de design da Room',
  })) as { sessionId: string; ccSessionId: string | null }
  MOTHER = started.sessionId
  let motherCc = started.ccSessionId ?? ''
  const motherUp = await waitFor(
    'mãe viva (stub idle)',
    async () => {
      motherCc = (await live()).find((s) => s.id === MOTHER)?.ccSessionId ?? motherCc
      return !!motherCc && logOf(motherCc).includes('status:idle')
    },
    30_000,
  )
  seed.mother = { sessionId: MOTHER, ccSessionId: motherCc, up: motherUp }
  if (!motherUp) throw new Error('a mãe não subiu (stub sem status:idle)')

  // Cauda do tile: cada linha vira user + assistant no transcript do stub.
  const TAIL = ['Como está a revisão da Room?', 'Lista o que falta antes do design review']
  for (const text of TAIL) {
    await page.evaluate((a) => (window as any).api.sessions.write(a.id, `${a.text}\r`), {
      id: MOTHER,
      text,
    })
    await waitFor(`linha "${text}" no stub da mãe`, async () =>
      logOf(motherCc).includes(`line:${text}`),
    )
    await sleep(400)
  }

  // Filhas pelo MCP da mãe; pedido tipado + pergunta pelo MCP de cada filha.
  const asMother = await mcpAs(UD, fake.root, MOTHER)
  const kidA = await spawnChild(
    asMother,
    'room-filha-a',
    'Revisar a borda e o respiro do cartão Sua vez',
  )
  const kidB = await spawnChild(asMother, 'room-filha-b', 'Levar as ações secundárias para o menu')
  seed.children = { kidA, kidB }
  if (kidA)
    seed.decision = await mcpCall(await mcpAs(UD, fake.root, kidA.sessionId), 'handoff_ask', {
      handoffId: kidA.handoffId,
      kind: 'decision',
      question: DECISION_Q,
      options: [
        { key: 'A', label: 'Flag de atenção', detail: 'o mesmo token da fila' },
        { key: 'B', label: 'Acento do tema', detail: 'mais calmo, some no tema Claro' },
      ],
      recommendation: 'A',
      costOfError: 'refazer as capturas da revisão; reversível',
    })
  if (kidB)
    seed.question = await mcpCall(await mcpAs(UD, fake.root, kidB.sessionId), 'handoff_ask', {
      handoffId: kidB.handoffId,
      question: 'Posso tirar o Peek da linha e deixar só no menu "…"?',
    })

  // session_menu: a captura real do menu de permissão na tela da mãe.
  await page.evaluate(
    (id) =>
      (window as any).api.sessions.write(id, 'PEDE-PERMISSAO para rodar a suíte de capturas\r'),
    MOTHER,
  )
  const menuUp = await waitFor(
    'session_menu da mãe na projeção',
    async () =>
      (await attention()).some((i) => i.kind === 'session_menu' && i.sessionId === MOTHER),
    30_000,
  )
  seed.sessionMenu = menuUp
  seed.attention = (await attention()).map((i) => `${i.kind}/${i.severity}`)
  notes.push(`atenção semeada: ${JSON.stringify(seed.attention)}`)
  await closeOverlays(page)

  for (const T of THEMES) {
    await page.evaluate((id) => (window as any).api.prefs.set('theme', { presetId: id }), T.id)
    await page.reload()
    await waitBoot()
    await requireFrames(`tema ${T.id}`)
    await sleep(1200)

    // 1. Room inteira, cartão "Sua vez" aberto (o pedido tipado, se der).
    for (const W of WIDTHS) {
      await setWin(W.w, W.h)
      const name = `room-${T.name}-${W.tag}.png`
      if (!(await openRoom())) notes.push(`${name}: a sala abriu sem cartão "Sua vez"`)
      const isDecision = await openQueueItem('request', DECISION_MATCH)
      await ensurePista(false)
      const box = await openCard.boundingBox().catch(() => null)
      const inView = !!box && box.y >= 0 && box.y + 40 <= W.h
      if (box && !inView) await openCard.scrollIntoViewIfNeeded().catch(() => {})
      await parkMouse()
      await blur()
      await sleep(500)
      notes.push(
        `${name}: aberto=${await openKind()} pedidoTipado=${isDecision} cartãoNaTela=${inView}`,
      )
      await shot(name)
      if (W.tag === '900') await measureNarrow(T.name)
    }

    // Largura cheia daqui em diante.
    // 2. Close do cartão aberto.
    await shotOf(`cartao-aberto-${T.name}.png`, openCard)
    // 3. Menu "…" aberto.
    await moreMenuShot(`menu-mais-acoes-${T.name}.png`)
    // 6. Pista expandido com a Room ao fundo.
    if (await ensurePista(true)) {
      await parkMouse()
      await sleep(700)
      await shot(`pista-expandido-room-${T.name}.png`)
    } else notes.push(`pista-expandido-room-${T.name}: o Pista não expandiu`)
    await ensurePista(false)
    // 4. Tile com o disclosure fechado e aberto.
    await tileShots(T.name)
    // 5. Anel de foco por teclado nos 4 contêineres (só no escuro).
    if (T.id === DARK.id) await focusRings()
  }
  await closeOverlays(page).catch(() => {})
} catch (e) {
  const err = e as Error
  if (process.env.RR_DIAG) {
    await page.screenshot({ path: process.env.RR_DIAG, timeout: 8000 }).catch(() => {})
    const txt = await page.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => '')
    notes.push(`texto da tela: ${txt.replace(/\s+/g, ' ')}`)
  }
  notes.push(
    `${err instanceof NoFrames ? 'RODADA INVÁLIDA' : 'erro'}: ${err.message.split('\n')[0]}`,
  )
  exitCode = err instanceof NoFrames ? 3 : 1
}

await closeApp(app)

// ---------------- checks do set de capturas ----------------
const names = new Set(files.map((f) => f.name))
const expected: string[] = []
for (const T of THEMES) {
  for (const W of WIDTHS) expected.push(`room-${T.name}-${W.tag}.png`)
  expected.push(
    `cartao-aberto-${T.name}.png`,
    `menu-mais-acoes-${T.name}.png`,
    `tile-anteriores-fechado-${T.name}.png`,
    `tile-anteriores-aberto-${T.name}.png`,
    `pista-expandido-room-${T.name}.png`,
  )
}
expected.push(...Object.values(FOCUS_FILES))
const missing = expected.filter((n) => !names.has(n))
check('rodada', exitCode === 0 ? 'PASS' : 'FAIL', { exitCode, temas: THEMES.map((t) => t.id) })
const kids = seed.children as { kidA: unknown; kidB: unknown } | undefined
check(
  'mundo-semeado',
  (seed.mother as any)?.up && kids?.kidA && kids?.kidB && seed.decision && seed.sessionMenu
    ? 'PASS'
    : 'FAIL',
  {
    mae: (seed.mother as any)?.up ?? false,
    filhas: [!!kids?.kidA, !!kids?.kidB],
    pedidoTipado: !!seed.decision,
    pergunta: !!seed.question,
    sessionMenu: seed.sessionMenu ?? false,
  },
)
check('capturas-completas', missing.length === 0 ? 'PASS' : 'FAIL', {
  esperadas: expected.length,
  geradas: files.length,
  faltando: missing,
})
const ringBad = (Object.keys(FOCUS_FILES) as HostKind[])
  .map((k) => {
    const n = focusNotes.find((f) => f.container === k)
    if (!n) return `${k}: não tentado`
    if (!n.file) return `${k}: ${n.motivo}`
    if (!n.focusVisible) return `${k}: sem :focus-visible`
    if (n.duplicateOutline) return `${k}: anel duplicado no textarea`
    if (!n.outlineStyle || n.outlineStyle === 'none' || !parseFloat(String(n.outlineWidth)))
      return `${k}: sem contorno visível`
    if (k === 'queue-menu' && !(n.enter as { focoDentro?: boolean } | undefined)?.focoDentro)
      return `${k}: Enter não levou o foco para dentro de Mais ações`
    return null
  })
  .filter((x): x is string => x !== null)
check('foco-anel-4-conteineres', ringBad.length === 0 ? 'PASS' : 'FAIL', { problemas: ringBad })
const narrowBad: string[] = []
for (const T of THEMES) {
  const r = narrowRects[T.name]
  if (!r) {
    narrowBad.push(`${T.name}: não medido`)
    continue
  }
  const absent = NARROW_PARTS.filter((id) => !r[id])
  if (absent.length) {
    narrowBad.push(`${T.name}: sem ${absent.join(', ')}`)
    continue
  }
  NARROW_PARTS.forEach((a, i) =>
    NARROW_PARTS.slice(i + 1).forEach((b) => {
      if (overlaps(r[a]!, r[b]!)) narrowBad.push(`${T.name}: ${a} × ${b}`)
    }),
  )
}
check('estreito-sem-sobreposicao', narrowBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: narrowBad,
  retangulos: narrowRects,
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
  join(OUT, 'notes.json'),
  JSON.stringify(
    { summary, checks, files, notes, focus: focusNotes, seed, consoleErrors },
    null,
    2,
  ),
)
rmSync(SANDBOX, { recursive: true, force: true })
for (const n of notes) say(`nota ${n}`)
say(`erros de console: ${consoleErrors.length} ${JSON.stringify(consoleErrors.slice(0, 5))}`)
say(`arquivos: ${files.length}`)
say(`RESUMO: ${summary.pass} PASS · ${summary.fail} FAIL · ${summary.na} N-A`)
for (const [k, v] of rows) say(`  ${v.status.padEnd(4)} ${k}`)
say(`notas: ${join(OUT, 'notes.json')}`)
process.exit(exitCode)
