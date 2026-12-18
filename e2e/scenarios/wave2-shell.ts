// Validação visual + funcional do shell da Wave 2 no app buildado, depois da
// passada de design: boot seguro; o Pista (as 15 funções do antigo SessionStrip,
// o dock flutuante com o menu "⋯", só cards inteiros + "+N", aba focada pelo
// painel ativo do dockview, encerradas saem, motion ao expandir); Ctrl+J /
// Ctrl+Shift+J e a regra do terminal; Equipe que recolhe sozinha a 900px; toolbar
// sem sobreposição (por texto e por elemento, com o chip "sua vez" à vista);
// Sidebar recolhível persistida e sem barra no item ativo; Home enxuta; Métricas
// com o bloco Modelos; desempenho na Home com sessões vivas; 5 temas × 2 larguras
// (Home, Projetos, Command Palette) e erros de console.
//
// Sessões: HOME fake + stubs do claude/codex (e2e/driver/fake-home.ts), repos
// descartáveis num sandbox do tmpdir, cópia do perfil (CM_DRIVE_SAFE=1). A filha
// nasce pelo MCP do próprio app (session_handoff com ?s=<mãe>), como no
// validate-child-lifecycle. O ÚNICO Encerrar é o da sessão stub w2-encerra, aberta
// aqui com o Pista vazio e conferida antes do clique (stub do HOME fake, único card,
// única sessão viva); sem a conferência, a função 15 fica "não exercitável". Tornar
// mãe nunca é acionado; a aba fechada no item 8 é de sessão comum (só tira a aba).
//
// Rodar (com out/ buildado e nativos na ABI do Electron), sem pipe na saída:
//   npx tsx e2e/scenarios/wave2-shell.ts > <log> 2>&1
// W2_SKIP_15=1 pula o passo 15 (fica N-A); W2_ONLY_15=1 faz só boot + passo 15, com a
// sonda de foco em volta do Encerrar, e grava em wave2-shell/only-15/.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CDPSession, Locator } from 'playwright'
import { captureLogs } from '../driver/capture'
import { attributeLongTasks, startCpuProfile, stopCpuProfile } from '../driver/cpu-profile'
import { cleanCopy, closeOverlays, mcpAs } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { writeRoomClaudeStub } from '../driver/room-stub'
import {
  dockviewTabs as measureDockviewTabs,
  homeComposition,
  homeOverflow as measureHome,
  metricsModels,
  pistaLayout,
  sidebarState,
  startDockSampler,
  startLongTaskProbe,
  stopDockSampler,
  stopLongTaskProbe,
  toolbarOverlap as measureToolbar,
  toolbarRects,
} from './wave2-measure'
import { queryDb } from '../driver/inspect'
import { REPO_ROOT, copyRealUserData, launchApp, writeCopyPrefs } from '../driver/launch'
import {
  collectPerf,
  installPerfProbe,
  markPerf,
  parsePerfLines,
  peekPerf,
  summarizePerf,
} from '../driver/perf'
import { CHILD_HIBERNATE_AFTER_MIN_PREF, HIBERNATE_AFTER_MIN_PREF } from '../../shared/hibernate'

const RUN_ID = Date.now()
const SKIP_15 = process.env.W2_SKIP_15 === '1'
const ONLY_15 = process.env.W2_ONLY_15 === '1'
// Subpasta no ONLY_15: as duas rodadas não pisam no result.json nem nas capturas uma da outra.
const SHOTS = join(
  REPO_ROOT,
  '.cm-drive',
  'screenshots',
  'wave2-shell',
  ...(ONLY_15 ? ['only-15'] : []),
)
const SANDBOX = join(tmpdir(), `w2-shell-${RUN_ID}`)
mkdirSync(SHOTS, { recursive: true })
mkdirSync(SANDBOX, { recursive: true })

// Ids de src/lib/themes.ts (Vácuo, Sinal, Gelo, Papaia, Claro).
const THEMES = (process.env.W2_THEMES ?? 'slate,forest,ocean,ember,paper').split(',')
const WIDTHS = [
  { tag: 'w900', w: 900, h: 1000 },
  { tag: 'full', w: 1600, h: 1000 },
] as const
const PERF_MS = 30_000
const ONLY_THEMES = process.env.W2_ONLY_THEMES === '1'
// W2_RECAP=1: boot + sessões + as 4 telas da conferência final (Home no Claro,
// Métricas cheia, menu do Pista, Pista a 900 px em Projetos), com as medidas de cada.
const RECAP = process.env.W2_RECAP === '1'
const ACT = 8000
// As 15 funções do Pista (numeração do PistaDock.test.tsx).
const PISTA_FNS = [
  '01-clique-foca',
  '02-hover-acoes',
  '03-fixar-primeiro',
  '04-menu-contexto',
  '05-tooltip',
  '06-estado',
  '07-badges',
  '08-aba-focada',
  '09-maes-filhas',
  '10-2o-plano',
  '11-mais-n',
  '12-aguardando-fora',
  '13-filtro',
  '14-seletor',
  '15-vazio-encerradas',
]

type Status = 'PASS' | 'FAIL' | 'N-A'
const items: Record<string, { status: Status; evidence: unknown }> = {}
const pista: Record<string, { status: Status; evidence: unknown }> = {}
const notes: string[] = []
// Fora do enc: se a captura depois do clique travar (NoFrames), o fn('15…') nunca roda.
let focusProbe: Record<string, unknown> | null = null
const measures: Array<{
  theme: string
  w: string
  crewExp: unknown
  tbHome: any
  tbProj: any
  home: any
  dv: any
}> = []
const shotsTaken: Array<{ name: string; png: { w: number; h: number }; inner?: unknown }> = []
const consoleErrors: Array<{ phase: string; kind: string; text: string }> = []
let phase = 'boot'
const say = (m: string) => console.log(`[w2] ${m}`)
const item = (k: string, status: Status, evidence: unknown) => {
  items[k] = { status, evidence }
  say(`${status} item ${k} ${JSON.stringify(evidence).slice(0, 400)}`)
}
const fn = (k: string, status: Status, evidence: unknown) => {
  pista[k] = { status, evidence }
  say(`${status} pista ${k} ${JSON.stringify(evidence).slice(0, 400)}`)
}

// ---------------- sandbox: repos descartáveis ----------------
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' })
const REPOS = [
  'w2-encerra',
  'w2-mae',
  'w2-anda',
  'w2-ocio',
  'w2-codex',
  'w2-extra-a',
  'w2-extra-b',
  'w2-espera',
  'w2-filha',
]
for (const r of REPOS) {
  const d = join(SANDBOX, r)
  mkdirSync(d, { recursive: true })
  git(d, 'init', '-q')
  writeFileSync(join(d, 'README.md'), 'x\n')
  git(d, 'add', '.')
  git(d, 'commit', '-qm', 'init')
}

const fake = createFakeHome({ parentDir: SANDBOX })
// Stub da Room: 'PEDE-PERMISSAO' desenha a captura REAL do menu de permissão do
// claude 2.1.286 e grava 'waiting' — é o que põe a sessão na fila de atenção.
const roomStub = writeRoomClaudeStub(
  fake,
  join(REPO_ROOT, 'shared/tui/__fixtures__/claude-2.1.286-permission-bash.ansi'),
)
const userData = copyRealUserData()
const P0 = (
  await queryDb<{ id: string }>(userData, 'SELECT id FROM projects ORDER BY position LIMIT 1')
)[0].id
const feature = (
  await queryDb<{ id: string; title: string }>(
    userData,
    "SELECT id, title FROM features WHERE status NOT IN ('done','archived') ORDER BY updated_at DESC LIMIT 1",
  )
)[0]
await cleanCopy(userData, (db: any) => {
  for (const [i, r] of REPOS.entries())
    db.run(
      'INSERT INTO repos (id, project_id, label, path, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [r, P0, r, join(SANDBOX, r), 980 + i, RUN_ID],
    )
})
writeCopyPrefs(userData, {
  claude_command: roomStub,
  codex_command: fake.fakeCliPath('codex'),
  keybindings: null,
  'app.showIntroOnBoot': JSON.stringify(false),
  'session.defaultPaneMode': JSON.stringify('terminal'),
  'handoffs.requireApproval': JSON.stringify(false),
  [HIBERNATE_AFTER_MIN_PREF]: JSON.stringify(0),
  [CHILD_HIBERNATE_AFTER_MIN_PREF]: JSON.stringify(0),
  'gpu.disabled': JSON.stringify(false),
  'gpu.disabledByUser': JSON.stringify(false),
  'gpu.autoDisabled': null,
  'shell.sidebarCollapsed': null,
  'pista.expanded.projects': null,
  'pista.expanded.other': null,
  'strip.pinnedSessions': null,
  // Padrão do app é LIGADO; o cenário parte de 'todas' e liga no item 13.
  'sessions.mothersAndAttentionOnly': JSON.stringify(false),
  theme: JSON.stringify({ presetId: 'slate' }),
})
delete process.env.CM_DISABLE_GPU

const { app, page, mainOutput } = await launchApp({
  userDataDir: userData,
  env: { ...fake.env, CM_PERF: '1' },
})
const electronProc = app.process()
// Uma vez, no launch (não é vigia): o GNOME não deixa janela nova roubar o foco de
// quem está digitando em outra, e a janela coberta para de receber quadros.
await app
  .evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w?.setAlwaysOnTop(true)
    w?.moveTop()
    w?.focus()
  })
  .catch(() => {})
process.on('exit', () => {
  try {
    electronProc.kill('SIGKILL')
  } catch {
    // já saiu
  }
})
const logs = captureLogs(app, page)
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push({ phase, kind: 'console.error', text: m.text() })
})
page.on('pageerror', (e) => consoleErrors.push({ phase, kind: 'pageerror', text: e.message }))
// Nenhum diálogo é confirmado: um confirm de Encerrar (filha trabalhando) seria recusado.
page.on('dialog', (d) => {
  notes.push(`dialog inesperado: ${d.message()}`)
  void d.dismiss()
})

// ---------------- helpers ----------------
const shim = () => page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)')
const sleep = (ms: number) => page.waitForTimeout(ms)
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
type Clip = { x: number; y: number; width: number; height: number }
// clip: um Locator (recorte em volta dele, com folga para os popovers acima) ou um retângulo.
async function shot(name: string, clip?: Locator | Clip): Promise<string | null> {
  const file = join(SHOTS, `${name}.png`)
  try {
    let rect: Clip | undefined
    if (clip && 'boundingBox' in clip) {
      const box = await clip.boundingBox({ timeout: 3000 })
      if (box)
        rect = {
          x: Math.max(0, box.x - 8),
          y: Math.max(0, box.y - 120),
          width: box.width + 16,
          height: box.height + 128,
        }
    } else rect = clip as Clip | undefined
    await page.screenshot({ path: file, timeout: 10_000, ...(rect ? { clip: rect } : {}) })
    const inner = await page.evaluate(() => ({
      w: innerWidth,
      h: innerHeight,
      dpr: devicePixelRatio,
    }))
    shotsTaken.push({ name, png: pngSize(file), inner })
    return file
  } catch (e) {
    notes.push(`screenshot ${name} falhou: ${(e as Error).message.split('\n')[0]}`)
    // Screenshot preso = quase sempre janela sem quadros: classifica a rodada.
    await requireFrames(`screenshot ${name}`)
    return null
  }
}
async function frames(ms = 1500): Promise<number> {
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
  if (n === 0) {
    const win = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      return {
        visible: w.isVisible(),
        minimized: w.isMinimized(),
        focused: w.isFocused(),
        bounds: w.getBounds(),
      }
    })
    throw new NoFrames(`sem quadros em ${where}: ${JSON.stringify(win)}`)
  }
  return n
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
    const inner = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
    if (Math.abs(inner.w - w) <= 4) return inner
    notes.push(`setSize ${w}x${h} se perdeu (tentativa ${i + 1}): ${JSON.stringify(inner)}`)
  }
  return page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
}
const rail = (id: string) => page.getByTestId(`rail-${id}`)
const frameLog: string[] = []
async function goArea(id: string) {
  await rail(id).click({ timeout: ACT })
  await sleep(600)
  const n = await frames(500)
  frameLog.push(`${phase}:${id}:${n}`)
  if (n === 0) await requireFrames(`área ${id}`)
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
const cards = dock.locator('[data-strip-chip]')
// O nome do card é o começo do aria-label do botão que o cobre ("<nome> · <estado>").
const card = (label: string) =>
  cards.filter({ has: page.locator(`[data-pista-card-main][aria-label^="${label} · "]`) }).first()
// Sem rolagem: o card que desceu de linha fica inerte com data-clipped-hidden.
const isClipped = (target: Locator) =>
  target.evaluate((el) => el.hasAttribute('data-clipped-hidden')).catch(() => null)
async function pickVisible(labels: string[]): Promise<string | null> {
  for (const l of labels)
    if ((await card(l).count()) > 0 && (await isClipped(card(l))) === false) return l
  return null
}
const MENU_PANEL = 'div.fixed.min-w-40'
type Live = {
  id: string
  ccSessionId: string | null
  status: string
  provider?: string
  repo: { id: string } | null
  title?: string | null
  name?: string | null
}
const live = () =>
  page.evaluate(() => (window as any).api.sessions.listLiveGlobal()) as Promise<Live[]>
const stubPid = (cc: string) =>
  fake.readSessionFiles().find((f) => f.data.sessionId === cc)?.data.pid ?? null
async function cardNames(): Promise<string[]> {
  return cards.evaluateAll((els) =>
    els.map(
      (e) =>
        (e.querySelector('[data-pista-card-main]')?.getAttribute('aria-label') ?? '').split(
          ' · ',
        )[0],
    ),
  )
}
async function focusedNames(): Promise<string[]> {
  return cards.evaluateAll((els) =>
    els
      .filter((e) => e.hasAttribute('data-focused'))
      .map(
        (e) =>
          (e.querySelector('[data-pista-card-main]')?.getAttribute('aria-label') ?? '').split(
            ' · ',
          )[0],
      ),
  )
}
// Espera o Pista parar de animar: altura da faixa (ou do dock, se vazio) igual em
// 2 quadros seguidos E nenhuma animação finita rodando no dock (a transição de
// altura, a entrada em cascata dos cards, o pulso de "Sua vez"). Só a altura não
// basta: logo depois do clique, os 1ºs quadros ainda repetem a altura inicial.
// Hover e clique em card no meio da expansão erram o alvo (rodada 4: o Encerrar
// estourou o timeout porque as ações do hover não apareceram).
async function waitPistaSettled(timeoutMs = 3000) {
  await shim()
  const r = await page.evaluate(
    (timeoutMs) =>
      new Promise<{ settled: boolean; frames: number; h: number | null }>((resolve) => {
        const d = document.querySelector('[data-testid="pista-dock"]') as HTMLElement | null
        if (!d) return resolve({ settled: true, frames: 0, h: null })
        const t0 = performance.now()
        let last = -1
        let same = 0
        let n = 0
        const tick = () => {
          n++
          const el = (d.querySelector('[data-testid="session-strip-scroll"]') ?? d) as HTMLElement
          const h = el.getBoundingClientRect().height
          same = Math.abs(h - last) < 0.25 ? same + 1 : 0
          last = h
          const running = d
            .getAnimations({ subtree: true })
            .some(
              (a) =>
                a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity,
            )
          const settled = same >= 2 && !running
          if (settled || performance.now() - t0 > timeoutMs)
            return resolve({ settled, frames: n, h: Math.round(h * 10) / 10 })
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    timeoutMs,
  )
  if (!r.settled) notes.push(`Pista não assentou em ${timeoutMs} ms: ${JSON.stringify(r)}`)
  return r
}
async function ensurePistaExpanded(want: boolean) {
  const cur = (await dock.getAttribute('data-expanded')) === 'true'
  if (cur !== want) await page.getByTestId('pista-toggle').click({ timeout: ACT })
  await waitPistaSettled()
}
// O "⋯" do Pista: filtro de foco, seletor e a dica do Ctrl+J só existem com ele aberto.
const pistaMenuBtn = page.getByTestId('pista-menu')
const pistaMenuPanel = () => page.getByTestId('session-strip-focus-toggle').locator('xpath=..')
async function openPistaMenu(): Promise<boolean> {
  if ((await pistaMenuBtn.getAttribute('aria-expanded')) !== 'true')
    await pistaMenuBtn.click({ timeout: ACT })
  return page
    .getByTestId('session-strip-focus-toggle')
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false)
}
async function closePistaMenu() {
  if ((await pistaMenuBtn.getAttribute('aria-expanded')) === 'true') {
    await page.keyboard.press('Escape')
    await sleep(300)
  }
}
async function setSidebar(expanded: boolean) {
  const btn = page.getByTestId('sidebar-collapse')
  const isExpanded = (await btn.getAttribute('aria-label')) === 'Recolher barra lateral'
  if (isExpanded !== expanded) {
    await btn.click({ timeout: ACT })
    await sleep(600)
  }
}
const crewDock = () => page.getByTestId('crew-dock').first()
async function ensureCrewExpanded() {
  const cd = crewDock()
  if (!(await cd.count())) return 'sem crew-dock'
  if ((await cd.getAttribute('data-expanded')) !== 'true') {
    await cd.locator('button').first().click({ timeout: ACT })
    await sleep(600)
  }
  return crewDock().getAttribute('data-expanded')
}
// prefers-reduced-motion emulado: emulateMedia do Playwright e, se o Electron
// recusar, o Emulation.setEmulatedMedia do CDP (a sessão fica aberta até desligar).
let motionCdp: CDPSession | null = null
async function setReducedMotion(on: boolean) {
  let via = 'emulateMedia'
  try {
    await page.emulateMedia({ reducedMotion: on ? 'reduce' : 'no-preference' })
  } catch (e) {
    via = `cdp (${(e as Error).message.split('\n')[0].slice(0, 60)})`
    motionCdp ??= await page.context().newCDPSession(page)
    await motionCdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: on ? 'reduce' : '' }],
    })
    if (!on) {
      await motionCdp.detach().catch(() => {})
      motionCdp = null
    }
  }
  await sleep(200)
  const matches = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  return { via, matches }
}

const toolbarOverlap = () => measureToolbar(page)
const homeOverflow = () => measureHome(page)
const dockviewTabs = () => measureDockviewTabs(page)

// ^J que chegou à stub: o stub loga cada byte lido como key:<hex>.
function ctrlJBytes(cc: string | null): number | null {
  const pid = stubPid(cc ?? '')
  if (pid === null) return null
  try {
    const text = readFileSync(join(fake.logDir, `room-claude-${pid}.log`), 'utf8')
    return (text.match(/^key:0a$/gm) ?? []).length
  } catch {
    return null
  }
}

async function spawn(label: string, provider: 'claude' | 'codex' = 'claude'): Promise<Live> {
  const before = new Set((await live()).map((s) => s.id))
  await blur()
  await page.keyboard.press('Control+n')
  const search = page.getByPlaceholder('Nova sessão — escolher repo…')
  await search.waitFor({ state: 'visible', timeout: 10_000 })
  await search.fill(label)
  await search.press('Enter')
  const dialog = page.locator('div.fixed.inset-0', { hasText: `Nova sessão · ${label}` })
  await dialog.waitFor({ state: 'visible', timeout: 10_000 })
  if (provider === 'codex') {
    await dialog.getByTestId('spawn-provider').locator('[data-provider="codex"]').click()
    await dialog.getByRole('button', { name: 'Edita o workspace', exact: true }).click()
  } else {
    const standard = dialog.getByRole('button', { name: 'Padrão', exact: true })
    if (await standard.count()) await standard.first().click()
  }
  await dialog.getByPlaceholder('opcional').first().fill(label)
  await dialog.getByRole('button', { name: 'Abrir', exact: true }).click()
  let row: Live | undefined
  const ok = await waitFor(`sessão ${label}`, async () => {
    row = (await live()).find(
      (s) =>
        s.repo?.id === label &&
        !before.has(s.id) &&
        (provider === 'codex' ? s.provider === 'codex' : !!s.ccSessionId),
    )
    return !!row
  })
  if (!ok || !row) throw new Error(`a sessão ${label} não subiu`)
  return row
}
async function setStatus(s: Live, status: 'busy' | 'waiting' | 'idle') {
  const pid = stubPid(s.ccSessionId ?? '')
  if (pid === null) throw new Error(`sem stub para ${s.id}`)
  fake.setStatus(pid, status)
  const shown = status === 'busy' ? 'working' : status
  await waitFor(
    `status ${shown}`,
    async () => (await live()).find((r) => r.id === s.id)?.status === shown,
  )
}
function transcript(cc: string, lines: Array<['user' | 'assistant', string]>) {
  const dir = join(fake.home, '.claude', 'projects', 'w2')
  mkdirSync(dir, { recursive: true })
  const ts = new Date().toISOString()
  writeFileSync(
    join(dir, `${cc}.jsonl`),
    lines
      .map(([role, text], i) =>
        JSON.stringify(
          role === 'user'
            ? {
                type: 'user',
                uuid: `u${i}`,
                sessionId: cc,
                timestamp: ts,
                message: { role, content: text },
              }
            : {
                type: 'assistant',
                uuid: `a${i}`,
                sessionId: cc,
                timestamp: ts,
                message: {
                  id: `m${i}`,
                  role,
                  model: 'claude-e2e',
                  content: [{ type: 'text', text }],
                },
              },
        ),
      )
      .join('\n') + '\n',
  )
}

const watchdog = setTimeout(() => {
  notes.push('watchdog: 20 min')
  void finish(2)
}, 20 * 60_000)
let finishing: Promise<void> | null = null
// O padding do Pista vive na linha do conteúdo do AppShell ([data-content-row]),
// num lugar só: o contêiner rolável da área não soma de novo (pb = pt).
async function scrollPadding(selector: string) {
  return page.evaluate((selector) => {
    let el = document.querySelector(selector) as HTMLElement | null
    while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement
    const row = document.querySelector('[data-content-row]') as HTMLElement | null
    const dockEl = document.querySelector('[data-testid="pista-dock"]') as HTMLElement | null
    const sizer = dockEl?.previousElementSibling as HTMLElement | null
    return {
      achou: !!el && !!row,
      paddingBottom: el ? parseFloat(getComputedStyle(el).paddingBottom) : null,
      paddingTop: el ? parseFloat(getComputedStyle(el).paddingTop) : null,
      linhaPb: row ? parseFloat(getComputedStyle(row).paddingBottom) : null,
      overlapVar: getComputedStyle(row ?? document.documentElement)
        .getPropertyValue('--pista-overlap')
        .trim(),
      sobreposicao: dockEl && sizer ? dockEl.offsetHeight - sizer.offsetHeight : null,
    }
  }, selector)
}
type Pad = Awaited<ReturnType<typeof scrollPadding>>
const padOk = (p: Pad) =>
  p.achou &&
  (p.sobreposicao ?? 0) > 0 &&
  Math.abs((p.linhaPb ?? 0) - (p.sobreposicao ?? 0)) <= 1 &&
  Math.abs((p.paddingBottom ?? 0) - (p.paddingTop ?? 0)) <= 1

// Borda de baixo de um elemento contra o topo do painel do Pista (em repouso).
async function acimaDoPista(selector: string, last = false) {
  return page.evaluate(
    ({ selector, last }) => {
      const all = document.querySelectorAll<HTMLElement>(selector)
      const el = last ? all[all.length - 1] : all[0]
      const dockEl = document.querySelector('[data-testid="pista-dock"]') as HTMLElement | null
      if (!el || !dockEl) return { achou: false, n: all.length }
      const fundo = el.getBoundingClientRect().bottom
      const topoPista = dockEl.getBoundingClientRect().top
      return {
        achou: true,
        n: all.length,
        fundo: Math.round(fundo),
        topoPista: Math.round(topoPista),
        ok: fundo <= topoPista + 1,
      }
    },
    { selector, last },
  )
}

async function recap() {
  const setThemeId = async (id: string) => {
    await page.evaluate((id) => (window as any).api.prefs.set('theme', { presetId: id }), id)
    await page.reload()
    await waitBoot()
    await requireFrames(`tema ${id}`)
    await sleep(900)
  }
  const temaOriginal = await page.evaluate(() => (window as any).api.prefs.get('theme'))

  // 1. Home no Claro: linha 01 da Torre neutra (atenção só na barra) e nada
  //    inalcançável sob o Pista expandido.
  phase = 'recap-home-claro'
  await setWin(1600, 1000)
  await setThemeId('paper')
  await goArea('overview')
  await ensurePistaExpanded(true)
  await sleep(1200)
  const linha01 = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="tower-row"][data-state="your-turn"]')
    if (!row) return null
    const cs = getComputedStyle(row)
    return { fundo: cs.backgroundImage, cor: cs.backgroundColor, barra: cs.boxShadow }
  })
  const padHome = await scrollPadding('[data-testid="timing-tower"]')
  await shot('r1-home-claro')
  item(
    'r1-home-claro',
    (!linha01 || linha01.fundo === 'none') && padOk(padHome) ? 'PASS' : 'FAIL',
    { linha01, padHome },
  )

  // 2. Métricas cheia (tema original).
  phase = 'recap-metricas'
  await setThemeId((temaOriginal as any)?.presetId ?? 'slate')
  await goArea('metrics')
  await page
    .locator('section[aria-label="Modelos"]')
    .waitFor({ state: 'visible', timeout: 20_000 })
    .catch(() => notes.push('recap: bloco Modelos não apareceu em 20 s'))
  await sleep(800)
  const padMet = await scrollPadding('section[aria-label="Modelos"]')
  await shot('r2-metricas-full')
  item('r2-metricas-full', padOk(padMet) ? 'PASS' : 'FAIL', { padMet })

  // 3. Menu do Pista parado (fim da animação de entrada): opaco o bastante para ler.
  phase = 'recap-menu'
  await goArea('overview')
  await ensurePistaExpanded(true)
  await openPistaMenu()
  await sleep(600)
  const menu = await page.evaluate(() => {
    const panel = document
      .querySelector('[data-testid="session-strip-focus-toggle"]')
      ?.closest('[role="dialog"]') as HTMLElement | null
    if (!panel) return null
    const cs = getComputedStyle(panel)
    return {
      animacoes: panel.getAnimations().map((a) => a.playState),
      opacidade: cs.opacity,
      fundo: cs.backgroundColor,
      blur: cs.backdropFilter,
      gpuOff: document.documentElement.classList.contains('gpu-off'),
    }
  })
  await shot('r3-menu-pista')
  await closePistaMenu()
  const alpha = (c: string | undefined) => {
    const m = /rgba?\([^)]*?,\s*([\d.]+)\)$/.exec(c ?? '')
    return m ? Number(m[1]) : 1
  }
  item(
    'r3-menu-pista',
    !!menu &&
      menu.animacoes.every((p) => p === 'finished') &&
      menu.opacidade === '1' &&
      alpha(menu.fundo) >= 0.9 &&
      (menu.gpuOff || menu.blur !== 'none')
      ? 'PASS'
      : 'FAIL',
    { menu },
  )

  // 4. Pista a 900 px expandido em Projetos: transitório (Esc devolve o foco, clicar
  //    fora e escolher card recolhem).
  phase = 'recap-pista-900'
  await setWin(900, 1000)
  await goArea('projects')
  await ensurePistaExpanded(false)
  await sleep(500)
  // O composer (não o textarea auxiliar do xterm: de lá o Ctrl+J é do PTY).
  const composer = page.locator('[aria-label^="Escreva um prompt"]').first()
  await composer.focus({ timeout: ACT }).catch(() => {})
  const origem = await page.evaluate(
    () => document.activeElement?.getAttribute('aria-label')?.slice(0, 17) ?? null,
  )
  await page.keyboard.press('Control+j')
  await sleep(900)
  await shot('r4-pista-900-projetos')
  const abriu = await dock.getAttribute('data-expanded')
  await page.keyboard.press('Escape')
  await sleep(700)
  const esc = {
    estado: await dock.getAttribute('data-expanded'),
    foco: await page.evaluate(
      () => document.activeElement?.getAttribute('aria-label')?.slice(0, 17) ?? null,
    ),
  }
  await ensurePistaExpanded(true)
  // Clique fora num vazio da sidebar (sem efeito colateral de abrir projeto).
  await page.mouse.click(150, 950)
  await sleep(700)
  const fora = await dock.getAttribute('data-expanded')
  await ensurePistaExpanded(true)
  // Escolher clicando no NOME do card: ele fica por cima da camada do botão
  // principal, então o alvo do clique não é o botão.
  await dock
    .locator('[data-strip-chip]:not([data-clipped-hidden]) .truncate')
    .first()
    .click({ timeout: ACT })
  await sleep(700)
  const card = await dock.getAttribute('data-expanded')
  item(
    'r4-pista-900-transitorio',
    abriu === 'true' &&
      esc.estado === 'false' &&
      origem !== null &&
      esc.foco === origem &&
      fora === 'false' &&
      card === 'false'
      ? 'PASS'
      : 'FAIL',
    { origem, abriu, esc, fora, card },
  )
  await setWin(1600, 1000)

  // 5. Design Studio com o Pista expandido: o composer do Claude (absolute bottom-0
  //    na área) termina inteiro acima do painel.
  phase = 'recap-design'
  await goArea('design')
  await ensurePistaExpanded(true)
  await sleep(500)
  await page.getByRole('button', { name: 'Pedir ao Claude' }).first().click({ timeout: ACT })
  const askClaude = page.getByRole('dialog', { name: 'Ask Claude' })
  await askClaude.waitFor({ state: 'visible', timeout: ACT })
  await sleep(700)
  // O nome acessível pode vir de aria-labelledby: mede pelo locator.
  const caixa = await askClaude.boundingBox()
  const painel = await dock.boundingBox()
  const design = {
    achou: !!caixa && !!painel,
    fundo: caixa ? Math.round(caixa.y + caixa.height) : null,
    topoPista: painel ? Math.round(painel.y) : null,
    ok: !!caixa && !!painel && caixa.y + caixa.height <= painel.y + 1,
  }
  const padDesign = await scrollPadding('[data-content-row]')
  await shot('r5-design-pista')
  await page.keyboard.press('Escape')
  item(
    'r5-design-composer',
    design.achou && design.ok === true && Math.abs((padDesign.linhaPb ?? 0) - (padDesign.sobreposicao ?? 0)) <= 1
      ? 'PASS'
      : 'FAIL',
    { design, linhaPb: padDesign.linhaPb, sobreposicao: padDesign.sobreposicao },
  )

  // 6. Tarefas (lista longa) rolada até o fim: o último item fica acima do Pista.
  phase = 'recap-tarefas'
  await goArea('tasks')
  await ensurePistaExpanded(true)
  await page
    .getByRole('listitem')
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 })
    .catch(() => notes.push('recap: lista de tarefas vazia em 20 s'))
  const rolou = await page.evaluate(() => {
    const items = document.querySelectorAll<HTMLElement>('[data-testid="area-view"] li')
    let el: HTMLElement | null = items[items.length - 1] ?? null
    while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement
    if (!el) return null
    el.scrollTop = el.scrollHeight
    return { itens: items.length, rolavel: el.scrollHeight > el.clientHeight }
  })
  await sleep(600)
  const ultima = await acimaDoPista('[data-testid="area-view"] li', true)
  await shot('r6-tarefas-fim')
  item(
    'r6-tarefas-fim',
    !!rolou && ultima.achou && ultima.ok === true ? 'PASS' : 'FAIL',
    { rolou, ultima },
  )
}

async function finish(code: number) {
  finishing ??= (async () => {
    clearTimeout(watchdog)
    logs.stop()
    await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 15_000))])
    const rows = [
      ...Object.entries(items).map(([k, v]) => ({ k: `item ${k}`, s: v.status })),
      ...Object.entries(pista).map(([k, v]) => ({ k: `pista ${k}`, s: v.status })),
    ]
    const expectedFns = ONLY_THEMES || RECAP ? [] : ONLY_15 ? ['15-vazio-encerradas'] : PISTA_FNS
    const notRun = expectedFns.filter((k) => !(k in pista))
    const summary = {
      pass: rows.filter((r) => r.s === 'PASS').length,
      fail: rows.filter((r) => r.s === 'FAIL').length,
      na: rows.filter((r) => r.s === 'N-A').length,
      falhas: rows.filter((r) => r.s === 'FAIL').map((r) => r.k),
      naoExercitadas: rows.filter((r) => r.s === 'N-A').map((r) => r.k),
      pistaNaoRodou: notRun,
    }
    writeFileSync(
      join(SHOTS, 'result.json'),
      JSON.stringify(
        {
          summary,
          items,
          pista,
          notes,
          frameLog,
          consoleErrors,
          measures,
          shotsTaken,
          ...(focusProbe ? { focusProbe } : {}),
          logFile: logs.logFile,
        },
        null,
        2,
      ),
    )
    rmSync(SANDBOX, { recursive: true, force: true })
    say(`erros de console: ${consoleErrors.length}`)
    for (const n of notes) say(`nota ${n}`)
    say(`quadros por área: ${frameLog.join(' ')}`)
    say(`RESUMO: ${summary.pass} PASS · ${summary.fail} FAIL · ${summary.na} N-A`)
    for (const r of rows) say(`  ${r.s.padEnd(4)} ${r.k}`)
    if (notRun.length) say(`  funções do Pista que não rodaram: ${notRun.join(', ')}`)
    say(`result: ${join(SHOTS, 'result.json')} · log ${logs.logFile}`)
    process.exit(code)
  })()
  return finishing
}

// ---------------- sonda de foco do Encerrar (só W2_ONLY_15) ----------------
// Numa rodada, logo depois do clique no Encerrar, a janela ficou focused:false e parou de
// pintar. No main: quem nasceu, ganhou foco ou notificou perto do blur. No renderer: o foco
// e os quadros nos 2 s seguintes. Toda leitura tem prazo no Node: rAF parado não trava.
const PROBE_TIMEOUT_MS = 5000
// Evento do app a até 1 s do blur conta como "junto" dele.
const JUNTO_MS = 1000
type MainEvent = { t: number; ev: string; id?: number; [k: string]: unknown }
type FocusSample = { quando: string; v: boolean; t: number; vis: string }
type RendererProbe = {
  clickAt: number | null
  hasFocus: FocusSample[]
  quadros: number[]
  done: boolean
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | { erro: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ erro: string }>((r) => {
    timer = setTimeout(() => r({ erro: `timeout ${ms}ms` }), ms)
  })
  try {
    return await Promise.race([p.catch((e: Error) => ({ erro: e.message.split('\n')[0] })), late])
  } finally {
    clearTimeout(timer)
  }
}

async function armFocusProbe() {
  // O tsx (keepNames) embrulha as funções nomeadas em __name(), que o main não tem.
  await app.evaluate(() => {
    ;(globalThis as { __name?: unknown }).__name ??= (f: unknown) => f
  })
  const main = await withTimeout(
    app.evaluate(({ app: electronApp, BrowserWindow, Notification }) => {
      const log: Array<Record<string, unknown>> = []
      ;(globalThis as { __w2Focus?: unknown }).__w2Focus = log
      // Um throw num listener do main abriria o diálogo de erro do Electron, que rouba o
      // foco e contaminaria a medida: o extra é lido aqui dentro, com try.
      const push = (ev: string, extra: () => Record<string, unknown> = () => ({})) => {
        try {
          log.push({ t: Date.now(), ev, ...extra() })
        } catch (e) {
          log.push({ t: Date.now(), ev, erro: String(e) })
        }
      }
      const desc = (w: InstanceType<typeof BrowserWindow>) => ({
        id: w.id,
        title: w.getTitle(),
        url: w.webContents.getURL(),
        focusable: w.isFocusable(),
        visible: w.isVisible(),
      })
      const win = BrowserWindow.getAllWindows()[0]
      win.on('blur', () => push('main:blur'))
      win.on('focus', () => push('main:focus'))
      electronApp.on('browser-window-created', (_e, w) => {
        push('browser-window-created', () => desc(w))
        // Na criação a URL ainda vem vazia: uma 2ª leitura, uma vez só.
        setTimeout(() => {
          if (!w.isDestroyed()) push('browser-window-created+300ms', () => desc(w))
        }, 300)
      })
      electronApp.on('browser-window-focus', (_e, w) =>
        push('browser-window-focus', () => ({ id: w.id, title: w.getTitle() })),
      )
      electronApp.on('browser-window-blur', (_e, w) =>
        push('browser-window-blur', () => ({ id: w.id, title: w.getTitle() })),
      )
      electronApp.on('web-contents-created', (_e, wc) =>
        push('web-contents-created', () => ({ id: wc.id, type: wc.getType() })),
      )
      const proto = Notification?.prototype as
        { show?: (this: { title?: string }) => void } | undefined
      const show = proto?.show
      if (proto && show)
        proto.show = function (this: { title?: string }) {
          push('notification', () => ({ title: this.title ?? null }))
          return show.call(this)
        }
      return {
        mainId: win.id,
        notificationEmbrulhada: !!show,
        janelas: BrowserWindow.getAllWindows().map((w) => ({
          id: w.id,
          title: w.getTitle(),
          visible: w.isVisible(),
          focused: w.isFocused(),
        })),
      }
    }),
    PROBE_TIMEOUT_MS,
  )
  await shim()
  const renderer = await withTimeout(
    page.evaluate(() => {
      const p: RendererProbe = { clickAt: null, hasFocus: [], quadros: [0, 0, 0, 0], done: false }
      ;(globalThis as { __w2Probe?: RendererProbe }).__w2Probe = p
      const sample = (quando: string) =>
        p.hasFocus.push({
          quando,
          v: document.hasFocus(),
          t: Date.now(),
          vis: document.visibilityState,
        })
      sample('antes')
      // Captura no document: roda antes do onClick do React, no próprio clique.
      document.addEventListener(
        'click',
        () => {
          p.clickAt = Date.now()
          sample('clique')
          for (const ms of [100, 500, 2000]) setTimeout(() => sample(`+${ms}ms`), ms)
          const t0 = performance.now()
          // Quadros por janela de 500 ms; se o rAF parar, as janelas seguintes ficam em 0.
          const tick = () => {
            const i = Math.floor((performance.now() - t0) / 500)
            if (i < p.quadros.length) {
              p.quadros[i]++
              requestAnimationFrame(tick)
            }
          }
          requestAnimationFrame(tick)
          setTimeout(() => {
            p.done = true
          }, 2100)
        },
        { capture: true, once: true },
      )
      return true
    }),
    PROBE_TIMEOUT_MS,
  )
  return { main, renderer }
}

async function readFocusProbe(
  armed: Awaited<ReturnType<typeof armFocusProbe>>,
  clickedAt: number,
): Promise<Record<string, unknown>> {
  const erros: string[] = []
  if ('erro' in armed.main) erros.push(`instalar no main: ${armed.main.erro}`)
  if (typeof armed.renderer === 'object') erros.push(`instalar no renderer: ${armed.renderer.erro}`)
  // Espera o fim das janelas de quadros (2 s depois do clique) lendo do Node, com prazo.
  const deadline = clickedAt + 2100 + PROBE_TIMEOUT_MS
  let r: RendererProbe | null = null
  for (;;) {
    const got = await withTimeout(
      page.evaluate(() => (globalThis as { __w2Probe?: RendererProbe }).__w2Probe ?? null),
      PROBE_TIMEOUT_MS,
    )
    if (got && 'erro' in got) erros.push(`ler o renderer: ${got.erro}`)
    else r = got
    if (r?.done || Date.now() > deadline) break
    await new Promise((res) => setTimeout(res, 200))
  }
  if (!r?.done) erros.push('renderer: as janelas de 2 s não fecharam no prazo')
  const after = await withTimeout(
    app.evaluate(({ BrowserWindow }) => ({
      eventos: ((globalThis as { __w2Focus?: unknown }).__w2Focus ?? []) as MainEvent[],
      janelas: BrowserWindow.getAllWindows().map((w) => ({
        id: w.id,
        title: w.getTitle(),
        visible: w.isVisible(),
        focused: w.isFocused(),
      })),
    })),
    PROBE_TIMEOUT_MS,
  )
  if ('erro' in after) erros.push(`ler o main: ${after.erro}`)
  const mainId = 'erro' in armed.main ? null : armed.main.mainId
  // Relógio: o do clique visto no renderer; sem ele, o do Node logo depois do click().
  const clickAt = r?.clickAt ?? clickedAt
  const eventos = ('erro' in after ? [] : after.eventos).map((e) => ({ ...e, ms: e.t - clickAt }))
  const blur = eventos.find((e) => e.ev === 'main:blur')
  const junto = blur
    ? eventos.filter(
        (e) =>
          Math.abs(e.t - blur.t) <= JUNTO_MS &&
          (e.ev === 'browser-window-created' ||
            e.ev === 'notification' ||
            e.ev === 'web-contents-created' ||
            (e.ev === 'browser-window-focus' && e.id !== mainId)),
      )
    : []
  // Sem os listeners do main, "sem blur" seria mentira: sem-sonda.
  const causa =
    mainId === null || 'erro' in after
      ? 'sem-sonda'
      : !blur
        ? 'sem-blur'
        : junto.length
          ? 'app'
          : 'externa'
  return {
    causa,
    blurMs: blur ? blur.ms : null,
    juntoJanelaMs: JUNTO_MS,
    junto,
    mainId,
    cliqueVistoNoRenderer: r?.clickAt != null,
    notificationEmbrulhada: 'erro' in armed.main ? null : armed.main.notificationEmbrulhada,
    janelasAntes: 'erro' in armed.main ? null : armed.main.janelas,
    janelasDepois: 'erro' in after ? null : after.janelas,
    eventos,
    hasFocus: (r?.hasFocus ?? []).map((s) => ({
      quando: s.quando,
      v: s.v,
      ms: s.t - clickAt,
      vis: s.vis,
    })),
    quadrosPor500ms: r?.quadros ?? null,
    erros,
  }
}

async function step15() {
  // ================= 15. vazio; encerradas saem =================
  // Antes de qualquer outra sessão: com o Pista vazio, a stub w2-encerra é o único
  // card e a única sessão viva — é o que a guarda confere antes do Encerrar.
  phase = 'vazio'
  await goArea('overview')
  const emptyText = await dock.innerText().catch(() => '')
  await shot('00-home-pista-vazio')
  const emptyBefore = /Nenhuma sessão viva/.test(emptyText)
  const live0 = await live()
  phase = 'encerra'
  const enc: Record<string, unknown> = {
    vazioAntes: emptyBefore,
    textoVazio: emptyText.replace(/\s+/g, ' ').slice(0, 120),
    vivasAntes: live0.length,
  }
  let encStatus: Status = 'N-A'
  if (!emptyBefore || live0.length > 0) {
    enc.naoExercitavel =
      'o Pista não começou vazio (há sessão viva que não é do cenário): nada foi encerrado'
    encStatus = emptyBefore ? 'N-A' : 'FAIL'
  } else {
    const E = await spawn('w2-encerra')
    await waitFor('stub w2-encerra', async () => stubPid(E.ccSessionId ?? '') !== null)
    const pid = stubPid(E.ccSessionId ?? '')
    await goArea('overview')
    await ensurePistaExpanded(true)
    const only = card('w2-encerra')
    await waitFor('card w2-encerra', async () => (await only.count()) === 1, 10_000)
    await sleep(600)
    const vivas = (await live()).map((s) => s.id)
    const guard = {
      stubPid: pid,
      repo: E.repo?.id ?? null,
      vivas: vivas.length,
      cards: await cards.count(),
      rotulo: (await only.count())
        ? await only.locator('[data-pista-card-main]').getAttribute('aria-label')
        : null,
    }
    enc.guarda = guard
    const safe =
      pid !== null &&
      guard.repo === 'w2-encerra' &&
      vivas.length === 1 &&
      vivas[0] === E.id &&
      guard.cards === 1 &&
      !!guard.rotulo?.startsWith('w2-encerra · ')
    if (!safe) {
      enc.naoExercitavel =
        'a guarda não confirmou que o único card é a stub do cenário: nada foi encerrado'
    } else {
      // O card acabou de entrar (cascata): espera assentar antes do hover.
      await waitPistaSettled()
      await only.hover({ timeout: ACT })
      await sleep(300)
      await shot('01-encerra-hover', dock)
      const armed = ONLY_15 ? await armFocusProbe() : null
      // Só com o hover, as ações às vezes não estavam à vista no clique (2 de 3 rodadas,
      // causa não isolada). O foco no card também as revela (focus-within), sem depender
      // do mouse; o hover em si é provado no item 02.
      await only.locator('[data-pista-card-main]').focus({ timeout: ACT })
      const encerrar = only.getByRole('button', { name: 'Encerrar o processo desta sessão' })
      await encerrar.focus({ timeout: ACT })
      await encerrar.click({ timeout: ACT })
      const t0 = Date.now()
      const cardGone = await waitFor(
        'card da encerrada some',
        async () => (await cards.count()) === 0,
        3000,
      )
      const goneMs = Date.now() - t0
      const toast = await page
        .getByText('Sessão encerrada')
        .first()
        .isVisible()
        .catch(() => false)
      // Antes da captura: se ela travar sem quadros (NoFrames), a sonda já está gravada.
      if (armed) {
        focusProbe = await readFocusProbe(armed, t0)
        enc.focusProbe = focusProbe
        notes.push(`focusProbe ${JSON.stringify(focusProbe)}`)
      }
      await shot('02-encerra-toast')
      // O kill só sai depois da janela do Desfazer (5 s + graça): aí o main a solta.
      const leftMain = await waitFor(
        'encerrada sai do main',
        async () => !(await live()).some((s) => s.id === E.id),
        15_000,
      )
      const emptyAfter = /Nenhuma sessão viva/.test(await dock.innerText().catch(() => ''))
      let pidAlive: boolean | null = null
      if (pid !== null)
        try {
          process.kill(pid, 0)
          pidAlive = true
        } catch {
          pidAlive = false
        }
      Object.assign(enc, { cardGone, goneMs, toast, leftMain, emptyAfter, stubVivo: pidAlive })
      encStatus = cardGone && leftMain && emptyAfter ? 'PASS' : 'FAIL'
    }
  }
  // A poda de pins de sessões mortas exige um snapshot não-vazio de sessões vivas
  // (carência em pins-store): com a encerrada sozinha, não há como exercitá-la aqui.
  enc.podaDePins =
    'não exercitável aqui: só poda com snapshot não-vazio (coberta no PistaDock.test.tsx)'
  fn('15-vazio-encerradas', encStatus, enc)
}

try {
  // ================= 1. boot =================
  await setWin(1600, 1000)
  await waitBoot()
  const f0 = await requireFrames('boot')
  const gpu = await page.evaluate(() => (window as any).api.gpu.status()).catch(() => null)
  const out0 = mainOutput()
  const driveSafe = out0.split('\n').filter((l) => l.includes('[drive-safe]'))
  const abi = /NODE_MODULE_VERSION|compiled against a different Node\.js/.test(out0)
  item('1-boot', !abi && driveSafe.length > 0 ? 'PASS' : 'FAIL', {
    abiError: abi,
    driveSafe: driveSafe.map((l) => l.trim()),
    frames: f0,
    gpuOff: gpu?.hwAccelDisabled ?? null,
  })

  // ================= 15. vazio; encerradas saem =================
  // W2_SKIP_15=1: roda por último, sozinho, na rodada W2_ONLY_15=1 (com a sonda de foco).
  if (SKIP_15 || RECAP) fn('15-vazio-encerradas', 'N-A', { motivo: 'roda por último em W2_ONLY_15' })
  else await step15()
  // W2_ONLY_15=1: só boot + passo 15; finish() encerra o processo.
  if (ONLY_15) {
    phase = 'fim'
    await finish(0)
  }

  // ================= 2. sessões =================
  // Só cards inteiros na 1ª linha (2 a 5 a 1600 px): as extras (w2-extra-a/b) só
  // nascem depois do bloco de mãe e filha (04, 09, 10, 07, 13), para a w2-mae
  // estar na faixa quando o menu de contexto a marca. A w2-codex nasce já: o
  // selo de provider entra na leitura dos badges (07) dentro do bloco.
  phase = 'spawn'
  const S: Record<string, Live> = {}
  for (const r of ['w2-mae', 'w2-anda', 'w2-ocio']) S[r] = await spawn(r)
  S['w2-codex'] = await spawn('w2-codex', 'codex')
  S['w2-espera'] = await spawn('w2-espera')
  await waitFor('stubs gravaram', async () =>
    ['w2-mae', 'w2-anda', 'w2-ocio', 'w2-espera'].every(
      (r) => stubPid(S[r].ccSessionId ?? '') !== null,
    ),
  )
  transcript(S['w2-anda'].ccSessionId!, [
    ['user', 'roda a suíte'],
    ['assistant', 'Rodando a suíte de testes do módulo de faturamento…'],
  ])
  await setStatus(S['w2-mae'], 'idle')
  await setStatus(S['w2-ocio'], 'idle')
  await setStatus(S['w2-anda'], 'busy')
  const spawnExtras = async () => {
    phase = 'spawn-extras'
    for (const r of ['w2-extra-a', 'w2-extra-b']) S[r] = await spawn(r)
    await waitFor('stubs das extras gravaram', async () =>
      ['w2-extra-a', 'w2-extra-b'].every((r) => stubPid(S[r].ccSessionId ?? '') !== null),
    )
    await setStatus(S['w2-extra-a'], 'idle')
    await setStatus(S['w2-extra-b'], 'busy')
  }
  await page.evaluate(
    (id) => (window as any).api.sessions.write(id, 'PEDE-PERMISSAO\r'),
    S['w2-espera'].id,
  )
  await waitFor(
    'w2-espera waiting',
    async () => (await live()).find((r) => r.id === S['w2-espera'].id)?.status === 'waiting',
  )
  await sleep(1500)
  const attn = (await page.evaluate(() => (window as any).api.attention.list())) as Array<{
    kind: string
    sessionId: string | null
    menuReason?: string
  }>
  notes.push(
    `fila de atenção: ${JSON.stringify(attn.map((a) => `${a.kind}/${a.menuReason ?? ''}/${a.sessionId === S['w2-espera'].id ? 'espera' : a.sessionId}`))}`,
  )
  await sleep(1500)

  // Ctrl+Shift+J SEM filha: registra para onde o foco foi.
  phase = 'crew-sem-filha'
  await goArea('overview')
  await blur()
  await page.keyboard.press('Control+Shift+KeyJ')
  await sleep(600)
  const noCrew = await page.evaluate(() => ({
    crewDock: document.querySelectorAll('[data-testid="crew-dock"]').length,
    active: document.activeElement?.tagName ?? null,
    inCrew: !!document.activeElement?.closest('[data-testid="crew-dock"]'),
  }))
  notes.push(`Ctrl+Shift+J sem filha: ${JSON.stringify(noCrew)}`)

  // Filha pelo MCP (mãe = w2-mae), em 2º plano (sem aba).
  phase = 'handoff'
  const asM = await mcpAs(userData, fake.root, S['w2-mae'].id)
  const res = (await asM.call('session_handoff', {
    targetRepo: 'w2-filha',
    fromRepo: 'w2-mae',
    task: 'w2 filha: validação do shell',
    mode: 'plan',
    ...(feature ? { featureId: feature.id } : {}),
    force: true,
    forceReason: 'validação wave2-shell',
  })) as { handoffId?: string; error?: string }
  if (!res.handoffId)
    throw new Error(`session_handoff recusado: ${JSON.stringify(res).slice(0, 300)}`)
  let kid: Live | undefined
  await waitFor('filha viva', async () => {
    const hs = (await page.evaluate(() => (window as any).api.handoffs.list())) as Array<{
      id: string
      childSessionId: string | null
    }>
    const sid = hs.find((h) => h.id === res.handoffId)?.childSessionId
    kid = sid ? (await live()).find((s) => s.id === sid && !!s.ccSessionId) : undefined
    return !!kid && stubPid(kid.ccSessionId!) !== null
  })
  if (!kid) throw new Error('a filha não nasceu')
  await closeOverlays(page)
  const liveAll = await live()
  item('2-sessoes', liveAll.length >= 3 ? 'PASS' : 'FAIL', {
    n: liveAll.length,
    status: liveAll.map(
      (s) => `${s.repo?.id ?? '?'}:${s.status}${s.provider === 'codex' ? '(codex)' : ''}`,
    ),
    handoff: res.handoffId,
    feature: feature?.title ? 'sim' : 'não',
  })

  // W2_ONLY_THEMES=1: refeita só dos temas (as fases 4-10 já valeram noutra rodada).
  // Sem o bloco do Pista, as extras nascem já (no fluxo completo, depois do 13).
  if (ONLY_THEMES) await spawnExtras()
  if (RECAP) {
    await spawnExtras()
    await recap()
    phase = 'fim'
    await finish(0)
  }
  if (!ONLY_THEMES) {
    // ================= 4. Pista =================
    phase = 'pista'
    await requireFrames('pista')
    await setWin(1600, 1000)
    await goArea('overview')
    await ensurePistaExpanded(true)
    await sleep(800)
    await shot('10-home-pista-expandido')
    const names0 = await cardNames()
    const lay0 = (await pistaLayout(page)) as any
    notes.push(
      `ordem inicial: ${names0.join(' | ')} · fora da faixa: ${JSON.stringify(lay0.hidden)}`,
    )

    // (6) rótulo de estado em texto, sentence case; 2ª linha = fala/projeto, nunca o nome
    const states = await cards.evaluateAll((els) =>
      els.map((e) => {
        const st = e.querySelector('[data-testid="pista-card-state"]') as HTMLElement | null
        return {
          name: (e.querySelector('[data-pista-card-main]')?.getAttribute('aria-label') ?? '').split(
            ' · ',
          )[0],
          s: st?.textContent ?? null,
          transform: st ? getComputedStyle(st).textTransform : null,
          sub: e.querySelector('[data-testid="pista-card-subtitle"]')?.textContent ?? null,
        }
      }),
    )
    const labels = new Set(states.map((s) => s.s))
    const sentenceCase = states.every((s) => s.transform === null || s.transform === 'none')
    const subNeverName = states.every(
      (s) => !s.sub || s.sub.trim().toLowerCase() !== s.name.trim().toLowerCase(),
    )
    const andaSub = states.find((s) => s.name === 'w2-anda')?.sub ?? null
    fn(
      '06-estado',
      labels.has('Sua vez') &&
        labels.has('Andando') &&
        labels.has('Ocioso') &&
        sentenceCase &&
        subNeverName &&
        /suíte de testes/.test(andaSub ?? '')
        ? 'PASS'
        : 'FAIL',
      { sentenceCase, subNeverName, andaSub, states },
    )

    // (5) tooltip com status e última fala
    const tipEspera = await card('w2-espera').getAttribute('title')
    const tipAnda = await card('w2-anda').getAttribute('title')
    fn(
      '05-tooltip',
      /aguardando você · .+\n.+/.test(tipEspera ?? '') && /suíte de testes/.test(tipAnda ?? '')
        ? 'PASS'
        : 'FAIL',
      { espera: tipEspera, anda: tipAnda },
    )

    // (14) seletor com a contagem de quem espera: mora no "⋯", que leva um ponto
    const menuAntes = {
      ponto: await page.getByTestId('pista-menu-attention').count(),
      title: await pistaMenuBtn.getAttribute('title'),
      filtroForaDoMenu: await page.getByTestId('session-strip-focus-toggle').count(),
      seletorForaDoMenu: await page.getByTestId('pista-open-switcher').count(),
      dicaForaDoMenu: await page.getByTestId('pista-menu-toggle').count(),
    }
    const menuAbriu = await openPistaMenu()
    const badge = await page
      .getByTestId('pista-waiting-badge')
      .innerText()
      .catch(() => null)
    const menuRows = await pistaMenuPanel()
      .locator('button')
      .allInnerTexts()
      .catch(() => [] as string[])
    const dicaCtrlJ = await page
      .getByTestId('pista-menu-toggle')
      .innerText()
      .catch(() => null)
    // Recorte: o dock + o painel do menu (abre acima do dock).
    const menuBox = await pistaMenuPanel()
      .boundingBox()
      .catch(() => null)
    const dockBox = await dock.boundingBox()
    if (menuBox && dockBox) {
      const x = Math.max(0, Math.min(menuBox.x, dockBox.x) - 12)
      const y = Math.max(0, Math.min(menuBox.y, dockBox.y) - 12)
      await shot('11-menu-pista-aberto', {
        x,
        y,
        // +8: o dock tem 12px de margem até a borda da janela; o recorte não passa dela.
        width: Math.max(menuBox.x + menuBox.width, dockBox.x + dockBox.width) + 8 - x,
        height: Math.max(menuBox.y + menuBox.height, dockBox.y + dockBox.height) + 8 - y,
      })
    } else await shot('11-menu-pista-aberto')
    await page.getByTestId('pista-open-switcher').click({ timeout: ACT })
    const switcherOpen = await page
      .getByPlaceholder('Buscar sessões por título ou projeto…')
      .waitFor({ state: 'visible', timeout: 5000 })
      .then(() => true)
      .catch(() => false)
    await shot('11b-seletor-pelo-menu')
    await page.keyboard.press('Escape')
    await sleep(400)
    fn(
      '14-seletor',
      menuAntes.ponto > 0 &&
        menuAntes.filtroForaDoMenu === 0 &&
        menuAntes.seletorForaDoMenu === 0 &&
        menuAntes.dicaForaDoMenu === 0 &&
        menuAbriu &&
        !!badge &&
        /Ctrl|J/.test(dicaCtrlJ ?? '') &&
        switcherOpen
        ? 'PASS'
        : 'FAIL',
      { menuAntes, menuAbriu, badge, menuRows, dicaCtrlJ, switcherOpen },
    )

    // (9) chip "↳ N em 2º plano"
    const bg = page.getByTestId('strip-background-children').first()
    const bgN = await bg.getAttribute('data-strip-background').catch(() => null)
    const bgText = await bg.innerText().catch(() => null)
    await shot('12-pista-2o-plano', dock)

    // (2) hover mostra Fixar/mãe/Encerrar no lugar do rótulo. Alvo: um card inteiro
    // na faixa (sem rolagem, o que desceu de linha não recebe hover).
    // Nunca a w2-mae: fixá-la mudaria a pré-condição do menu de contexto (04).
    const PIN = await pickVisible(['w2-anda', 'w2-ocio', 'w2-codex', 'w2-espera'])
    notes.push(`alvo do hover/fixar: ${PIN ?? 'nenhum card candidato na faixa'}`)
    if (!PIN) {
      fn('02-hover-acoes', 'N-A', {
        naoExercitavel: 'nenhum card candidato inteiro na faixa',
        names0,
      })
      fn('03-fixar-primeiro', 'N-A', { naoExercitavel: 'sem alvo para o hover', names0 })
    } else {
      await waitPistaSettled()
      await card(PIN).hover({ timeout: ACT })
      await sleep(400)
      const hover = await card(PIN).evaluate((el) => {
        const a = el.querySelector('[data-testid="strip-chip-actions"]') as HTMLElement | null
        const st = el.querySelector('[data-testid="pista-card-state"]') as HTMLElement | null
        return {
          visibility: a ? getComputedStyle(a).visibility : null,
          rotuloVisibility: st ? getComputedStyle(st).visibility : null,
          buttons: a
            ? [...a.querySelectorAll('button')].map(
                (b) => b.getAttribute('aria-label') ?? b.getAttribute('data-testid'),
              )
            : [],
          motherToggle: !!a?.querySelector('[data-testid="mother-pin-toggle"]'),
        }
      })
      await shot('13-pista-hover', dock)
      fn(
        '02-hover-acoes',
        hover.visibility === 'visible' &&
          hover.rotuloVisibility === 'hidden' &&
          hover.buttons.some((b) => /Fixar/.test(b ?? '')) &&
          hover.motherToggle &&
          hover.buttons.some((b) => /Encerrar/.test(b ?? ''))
          ? 'PASS'
          : 'FAIL',
        { alvo: PIN, ...hover },
      )

      // (3) fixar põe primeiro; o indicador fica sempre à vista, fora das ações.
      // As ações aparecem no hover ou com foco no card (focus-within): o 02 já provou
      // o hover; aqui o foco garante que o botão esteja visível no clique.
      await card(PIN).locator('[data-pista-card-main]').focus({ timeout: ACT })
      await card(PIN)
        .getByRole('button', { name: 'Fixar no início do Pista' })
        .click({ timeout: ACT })
      await sleep(700)
      await page.mouse.move(5, 300)
      await sleep(300)
      const names1 = await cardNames()
      const indicador = await card(PIN)
        .getByRole('button', { name: 'Desafixar do início do Pista' })
        .evaluate((b) => ({
          visivel: getComputedStyle(b).visibility === 'visible',
          foraDasAcoes: !b.closest('[data-testid="strip-chip-actions"]'),
        }))
        .catch(() => null)
      // Ordem nova: quem pede ação vem antes; a fixada é a primeira depois deles.
      const aguardando1 = await dock
        .locator('[data-strip-chip][data-waiting]')
        .evaluateAll((els) => els.map((el) => el.querySelector('.truncate')?.textContent ?? ''))
      const posEsperada = names1.filter((n) => aguardando1.includes(n)).length
      fn(
        '03-fixar-primeiro',
        names1[posEsperada] === PIN && !!indicador?.visivel && !!indicador?.foraDasAcoes
          ? 'PASS'
          : 'FAIL',
        {
          alvo: PIN,
          antes: names0.indexOf(PIN),
          depois: names1.indexOf(PIN),
          posEsperada,
          primeiro: names1[0],
          indicador,
        },
      )
    }

    // (4) menu de contexto: Marcar como mãe (aciona) — Tornar mãe só na filha, sem acionar.
    // Pré-condição: w2-mae inteira na faixa (as extras ainda não nasceram).
    await waitPistaSettled()
    const maeFora = await isClipped(card('w2-mae'))
    notes.push(`w2-mae na faixa antes do menu de contexto: ${maeFora === false}`)
    let menuMae: string[] = []
    if (maeFora === false) {
      await card('w2-mae').click({ button: 'right', timeout: ACT })
      await sleep(400)
      menuMae = await page.locator(`${MENU_PANEL} button`).allInnerTexts()
      await shot('14-menu-contexto-mae')
      const marcar = page.locator(`${MENU_PANEL} button`, { hasText: 'Marcar como mãe' }).first()
      if (await marcar.count()) await marcar.click({ timeout: ACT })
      else await page.keyboard.press('Escape')
      await sleep(900)
    } else notes.push(`w2-mae fora da faixa (${maeFora}): menu de contexto não aberto`)

    // (9) mães logo após quem pede ação e as fixadas, com divisor e coroa no nome.
    // O chip "Mães" saiu (3ª passada): o controle único é o filtro do menu "⋯".
    const maesFilter = await (async () => {
      await page.getByTestId('pista-menu').click({ timeout: ACT })
      await sleep(300)
      const n = await page.getByTestId('session-strip-focus-toggle').count()
      await page.keyboard.press('Escape')
      await sleep(200)
      return n
    })()
    const divider = await page.getByTestId('pista-mothers-divider').count()
    const maePinned = await card('w2-mae').getAttribute('data-pinned-mother')
    const names2 = await cardNames()
    // Ordem nova: "sua vez", depois as fixadas, depois as mães. Antes da w2-mae só
    // pode haver card esperando ou fixado (o w2-anda foi fixado no item 3).
    const antesDaMae = await dock.locator('[data-strip-chip]').evaluateAll((els) => {
      const i = els.findIndex((el) => el.querySelector('.truncate')?.textContent === 'w2-mae')
      return i < 0
        ? null
        : els.slice(0, i).map((el) => ({
            nome: el.querySelector('.truncate')?.textContent ?? '',
            esperando: el.hasAttribute('data-waiting'),
            fixado: !!el.querySelector('[aria-label="Desafixar do início do Pista"]'),
          }))
    })
    const maeLogoAposAcao = !!antesDaMae && antesDaMae.every((c) => c.esperando || c.fixado)
    fn(
      '09-maes-filhas',
      maesFilter > 0 && divider > 0 && maePinned === 'true' && maeLogoAposAcao
        ? 'PASS'
        : maeFora === false
          ? 'FAIL'
          : 'N-A',
      { maesFilter, divider, maePinned, primeiro: names2[0], antesDaMae },
    )

    // Abre a aba da filha pelo chip de 2º plano (evidência do item 10).
    let opened = false
    let bgFora: boolean | null = null
    if (await bg.count()) {
      // A marcação acima reordena a faixa (mãe vai para a seção Mães, o chip junto).
      await waitPistaSettled()
      bgFora = await bg.evaluate((el) => el.hasAttribute('data-clipped-hidden'))
      if (!bgFora) {
        await bg.click({ timeout: ACT })
        await sleep(400)
        const menuBg = await page.locator(`${MENU_PANEL} button`).allInnerTexts()
        notes.push(`menu do 2º plano: ${JSON.stringify(menuBg)}`)
        await shot('15-menu-2o-plano')
        await page.locator(`${MENU_PANEL} button`).first().click({ timeout: ACT })
        opened = await waitFor(
          'card da filha',
          async () => (await dock.locator('[data-strip-chip][data-depth="1"]').count()) > 0,
          10_000,
        )
      }
    }
    fn('10-2o-plano', bgN === '1' && /em 2º plano/.test(bgText ?? '') && opened ? 'PASS' : 'FAIL', {
      bgN,
      bgText,
      chipForaDaFaixa: bgFora,
      abriuAba: opened,
    })

    // Volta à Home para ver o Pista expandido com a filha aninhada logo depois da mãe.
    await goArea('overview')
    await ensurePistaExpanded(true)
    await sleep(600)
    const kidCard = dock.locator('[data-strip-chip][data-depth="1"]').first()
    let menuKid: string[] = []
    if ((await kidCard.count()) && (await isClipped(kidCard)) === false) {
      await kidCard.click({ button: 'right', timeout: ACT })
      await sleep(400)
      menuKid = await page.locator(`${MENU_PANEL} button`).allInnerTexts()
      await shot('16-menu-contexto-filha')
      await page.keyboard.press('Escape')
      await sleep(300)
    }
    await closeOverlays(page)
    fn(
      '04-menu-contexto',
      menuMae.some((t) => /Marcar como mãe/.test(t)) && menuKid.some((t) => /Tornar mãe/.test(t))
        ? 'PASS'
        : 'FAIL',
      { mae: menuMae, filha: menuKid, tornarMaeAcionado: false },
    )

    // (7) badges ↳ / coroa / provider / feature
    const badges = {
      nested: await dock.getByTestId('tab-child-nested').count(),
      motherChip: await dock.getByTestId('tab-mother-chip').count(),
      crown: await dock.locator('[data-strip-chip] [aria-label="Mãe"]').count(),
      provider: await dock.getByTestId('provider-badge').allInnerTexts(),
      feature: await dock.getByTestId('session-feature-chip').count(),
    }
    await shot('17-pista-badges', dock)
    // A marca da feature da filha nascida por handoff só aparece depois do reload
    // (índice hidratado uma vez): o veredito do 07 sai na fase da sidebar.
    // "↳ mãe" ausente é o esperado: a filha logo depois da mãe vem recuada, sem ele.
    const badgesPre = badges

    // (1) clique foca/abre a sessão (a partir da Home)
    await waitPistaSettled()
    const CLICK =
      (await pickVisible(PIN ? [PIN] : [])) ??
      (await pickVisible(['w2-anda', 'w2-ocio', 'w2-codex']))
    if (!CLICK)
      fn('01-clique-foca', 'N-A', { naoExercitavel: 'nenhum card inteiro na faixa para clicar' })
    else {
      await card(CLICK).click({ position: { x: 30, y: 12 }, timeout: ACT })
      await sleep(1200)
      // O destaque segue o painel ativo do dockview; o breadcrumb mostra só o último
      // segmento (o caminho inteiro fica no title e no sr-only).
      const tb = (await toolbarRects(page)) as any
      const afterClick = {
        alvo: CLICK,
        area: await rail('projects').getAttribute('aria-current'),
        breadcrumb: tb.breadcrumb,
        keyboardInPane: await page.evaluate(
          () =>
            document.activeElement?.closest('[data-session-id]')?.getAttribute('data-session-id') ??
            null,
        ),
        expected: S[CLICK]?.id ?? null,
        focusedAttr: await card(CLICK).getAttribute('data-focused'),
      }
      await shot('18-clique-abre-sessao')
      fn(
        '01-clique-foca',
        afterClick.area === 'page' &&
          afterClick.breadcrumb?.visible === CLICK &&
          (afterClick.breadcrumb?.title ?? '').includes(CLICK)
          ? 'PASS'
          : 'FAIL',
        afterClick,
      )
    }

    // (13) filtro de foco (no "⋯"): filha ociosa sai; o item mostra +N.
    // Pré-condição: a filha tem card (aba aberta no 10), está ociosa e NÃO é a aba
    // focada (o filtro mantém a focada) — o foco vai para a mãe pelo card dela.
    await setStatus(kid, 'idle')
    await waitPistaSettled()
    const maeNaFaixa13 = (await isClipped(card('w2-mae'))) === false
    if (maeNaFaixa13) {
      await card('w2-mae').click({ position: { x: 30, y: 12 }, timeout: ACT })
      await sleep(800)
    }
    const kidCardsBefore = await dock.locator('[data-strip-chip][data-depth="1"]').count()
    const kidFocada = await dock.locator('[data-strip-chip][data-depth="1"][data-focused]').count()
    const nBefore = await cards.count()
    await openPistaMenu()
    await page.getByTestId('session-strip-focus-toggle').click({ timeout: ACT })
    await sleep(900)
    const nOn = await cards.count()
    const kidCardsOn = await dock.locator('[data-strip-chip][data-depth="1"]').count()
    await openPistaMenu()
    const focusOn = {
      pressed: await page.getByTestId('session-strip-focus-toggle').getAttribute('aria-pressed'),
      text: await page.getByTestId('session-strip-focus-toggle').innerText(),
      title: await page.getByTestId('session-strip-focus-toggle').getAttribute('title'),
      n: nOn,
      kidCards: kidCardsOn,
    }
    await shot('19-filtro-foco', dock)
    await page.getByTestId('session-strip-focus-toggle').click({ timeout: ACT })
    await sleep(700)
    const nAfter = await cards.count()
    await closePistaMenu()
    fn(
      '13-filtro',
      kidCardsBefore > 0 &&
        focusOn.pressed === 'true' &&
        focusOn.kidCards === 0 &&
        focusOn.n < nBefore &&
        nAfter === nBefore
        ? 'PASS'
        : 'FAIL',
      {
        preCondicao: { maeNaFaixa: maeNaFaixa13, kidCards: kidCardsBefore, kidFocada },
        nBefore,
        ...focusOn,
        nAfterOff: nAfter,
      },
    )

    // Fim do bloco de mãe e filha: agora nascem as extras (faixa cheia para 11 e 12,
    // e as abas comuns que o 08 alterna).
    await spawnExtras()
    phase = 'pista'

    // (11) só cards inteiros + "+N" → seletor e (12) "+N" avisa quem espera fora,
    // a 900 px em Projetos (sem rolagem: o que desceu de linha é inerte).
    // Pré-condição do 12, montada de propósito: a w2-espera ("Sua vez") FORA da 1ª
    // linha. Na frente dela já vêm a seção Mães (mãe + filha) e a w2-anda fixada; se
    // ainda assim couber, fixa pelo hover (como o usuário) cards comuns à vista DEPOIS
    // dela — fixados vêm primeiro e a empurram para fora. Sem candidato, expande o
    // Pista (cards maiores, menos por linha).
    await setWin(900, 1000)
    await goArea('projects')
    await ensurePistaExpanded(false)
    await sleep(600)
    const fixadosPara12: string[] = []
    for (let i = 0; i < 4 && (await isClipped(card('w2-espera'))) === false; i++) {
      const ordem = await cardNames()
      const depois = ordem.slice(ordem.indexOf('w2-espera') + 1)
      const alvo = await pickVisible(
        ['w2-ocio', 'w2-extra-a', 'w2-extra-b', 'w2-codex'].filter(
          (l) => depois.includes(l) && !fixadosPara12.includes(l),
        ),
      )
      if (!alvo) break
      await waitPistaSettled()
      await card(alvo).hover({ timeout: ACT })
      await sleep(300)
      const fixar = card(alvo).getByRole('button', { name: 'Fixar no início do Pista' })
      if (!(await fixar.count())) break
      await fixar.click({ timeout: ACT })
      fixadosPara12.push(alvo)
      await page.mouse.move(5, 300)
      await sleep(700)
    }
    const expandiuPara12 = (await isClipped(card('w2-espera'))) === false
    if (expandiuPara12) await ensurePistaExpanded(true)
    await page.mouse.move(5, 300)
    await waitPistaSettled()
    const lay900 = (await pistaLayout(page)) as any
    // Cor do "+N": a mesma do rótulo "Sua vez" do card que espera (text-flag-attention)
    // e diferente da do "+" vizinho (text-dim).
    const cor12 = await page.evaluate(() => {
      const more = document.querySelector(
        '[data-testid="session-strip-more"]',
      ) as HTMLElement | null
      const suaVez = document.querySelector(
        '[data-strip-chip][data-waiting] [data-testid="pista-card-state"]',
      ) as HTMLElement | null
      const neutro = document.querySelector(
        '[data-testid="pista-new-session"]',
      ) as HTMLElement | null
      return {
        more: more ? getComputedStyle(more).color : null,
        peso: more ? getComputedStyle(more).fontWeight : null,
        classeAtencao: !!more?.classList.contains('text-flag-attention'),
        suaVez: suaVez ? getComputedStyle(suaVez).color : null,
        neutro: neutro ? getComputedStyle(neutro).color : null,
      }
    })
    await shot('20-pista-900-overflow')
    const corOk = !!cor12.more && cor12.more === cor12.suaVez && cor12.more !== cor12.neutro
    fn(
      '12-aguardando-fora',
      lay900.waitingHidden
        ? lay900.more?.waiting === 'true' &&
          /aguardando você/.test(lay900.more?.label ?? '') &&
          corOk
          ? 'PASS'
          : 'FAIL'
        : 'N-A',
      {
        esperaForaDaFaixa: lay900.waitingHidden,
        more: lay900.more,
        cor: cor12,
        preCondicao: {
          fixadosParaEmpurrar: fixadosPara12,
          expandiu: expandiuPara12,
          ordem: await cardNames(),
          naFaixa: lay900.shown,
        },
        ...(lay900.waitingHidden
          ? {}
          : { naoExercitavel: 'w2-espera continuou inteira na faixa mesmo depois da montagem' }),
      },
    )
    if (fixadosPara12.length) notes.push(`fixados para o 12 (seguem fixados): ${fixadosPara12}`)
    const more = page.getByTestId('session-strip-more')
    let moreOpens = false
    if (lay900.more) {
      await more.click({ timeout: ACT })
      moreOpens = await page
        .getByPlaceholder('Buscar sessões por título ou projeto…')
        .waitFor({ state: 'visible', timeout: 5000 })
        .then(() => true)
        .catch(() => false)
      await shot('22-overflow-abre-seletor')
      await page.keyboard.press('Escape')
      await sleep(400)
    }
    fn(
      '11-mais-n',
      lay900.hidden?.length > 0 &&
        lay900.moreOk &&
        lay900.shownOutside?.length === 0 &&
        lay900.hiddenNotInert?.length === 0 &&
        lay900.hiddenWithVisibilityHidden === 0 &&
        !/auto|scroll/.test(lay900.trackOverflowX ?? '') &&
        moreOpens
        ? 'PASS'
        : 'FAIL',
      {
        fora: lay900.hidden,
        naFaixa: lay900.shown,
        inteirosForaDoTrilho: lay900.shownOutside,
        foraSemInert: lay900.hiddenNotInert,
        overflowX: lay900.trackOverflowX,
        more: lay900.more?.text,
        esperado: lay900.expectedMore,
        moreOpens,
      },
    )

    // ---- 4a. forma do dock: cabeçalho, "⋯", cluster da direita, margem ----
    phase = 'pista-dock'
    await setWin(1600, 1000)
    await goArea('overview')
    await ensurePistaExpanded(true)
    await sleep(700)
    const layF = (await pistaLayout(page)) as any
    await shot('23-pista-dock-cheia', dock)
    const rightOk =
      layF.rightCluster?.includes('pista-new-session') &&
      layF.rightCluster.every(
        (t: string | null) => t === 'session-strip-more' || t === 'pista-new-session',
      )
    item(
      '4a-pista-dock',
      !layF.error &&
        /^Pista\s*\d{2}$/.test(layF.toggleText ?? '') &&
        layF.count === String(layF.cards).padStart(2, '0') &&
        layF.headTestids?.includes('pista-menu') &&
        rightOk &&
        !layF.menuOnlyOutside?.focusToggle &&
        !layF.menuOnlyOutside?.switcher &&
        !layF.menuOnlyOutside?.ctrlJHint &&
        layF.margin?.left > 0 &&
        layF.margin?.right > 0 &&
        layF.margin?.bottom > 0 &&
        layF.shownOutside?.length === 0 &&
        layF.moreOk
        ? 'PASS'
        : 'FAIL',
      layF,
    )

    // ---- 4b. motion: a altura anima ao expandir; com reduced motion, salta ----
    phase = 'pista-motion'
    await ensurePistaExpanded(false)
    await sleep(700)
    await startDockSampler(page)
    await page.getByTestId('pista-toggle').click({ timeout: ACT })
    await sleep(900)
    const anim = (await stopDockSampler(page)) as any
    await ensurePistaExpanded(false)
    await sleep(700)
    const rmOn = await setReducedMotion(true)
    await startDockSampler(page)
    await page.getByTestId('pista-toggle').click({ timeout: ACT })
    await sleep(700)
    const red = (await stopDockSampler(page)) as any
    const rmOff = await setReducedMotion(false)

    // Expandir e recolher o Pista sem long task (> 50 ms) e sem buraco de quadro
    // (> 50 ms entre quadros) na janela da animação, na Home e em Projetos com os
    // terminais abertos (7 sessões comuns + a filha). O painel cresce por cima do
    // conteúdo (scale na superfície, clip-path no conteúdo): clip-path nem sempre
    // fica no compositor, e é isso que esta medição vigia.
    const longTaskRun = async () => {
      const armed = await startLongTaskProbe(page, 600)
      await page.getByTestId('pista-toggle').click({ timeout: ACT })
      await sleep(900)
      const r = (await stopLongTaskProbe(page)) as any
      await waitPistaSettled()
      return { armed, estado: await dock.getAttribute('data-expanded'), ...r }
    }
    const resumoLt = (r: any) => ({
      longTasks: r.longTasks,
      maxMs: r.maxMs,
      frames: r.frames,
      fps: r.fps,
      maxFrameGapMs: r.maxFrameGapMs,
    })
    const semLongTask = (r: any) => r.armed && r.clicked && r.maxMs <= 50
    const semBuraco = (r: any) => (r.maxFrameGapMs ?? 999) <= 50

    await goArea('overview')
    await ensurePistaExpanded(false)
    await sleep(500)
    const homeExp = await longTaskRun()
    const homeRec = await longTaskRun()
    const home = {
      expandir: resumoLt(homeExp),
      recolher: resumoLt(homeRec),
      tasks: { expandir: homeExp.tasks, recolher: homeRec.tasks },
    }
    const pistaHomeOk =
      homeExp.estado === 'true' &&
      homeRec.estado === 'false' &&
      [homeExp, homeRec].every((r) => semLongTask(r) && semBuraco(r))

    await goArea('projects')
    await ensurePistaExpanded(false)
    await sleep(500)
    const terminais = await page.evaluate(() => ({
      abas: document.querySelectorAll('.dv-tab').length,
      xtermsVisiveis: [
        ...document.querySelectorAll<HTMLElement>('[data-session-id] .xterm'),
      ].filter((x) => {
        const r = x.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && getComputedStyle(x).visibility !== 'hidden'
      }).length,
    }))
    const ltExp = await longTaskRun()
    const ltRec = await longTaskRun()
    const projetos = {
      expandir: resumoLt(ltExp),
      recolher: resumoLt(ltRec),
      terminais,
      detalhe: {
        expandir: {
          armed: ltExp.armed,
          estado: ltExp.estado,
          tasks: ltExp.tasks,
          erro: ltExp.error,
        },
        recolher: {
          armed: ltRec.armed,
          estado: ltRec.estado,
          tasks: ltRec.tasks,
          erro: ltRec.error,
        },
      },
    }
    const projetosOk =
      terminais.xtermsVisiveis >= 7 &&
      ltExp.estado === 'true' &&
      ltRec.estado === 'false' &&
      [ltExp, ltRec].every((r) => semLongTask(r) && semBuraco(r))
    // O slot só reserva a altura do recolhido: expandir não empurra o conteúdo.
    const slotEstavel =
      anim.slot0 !== null && anim.slotMax !== null && anim.slotMax - anim.slot0 <= 0.5
    item(
      '4b-pista-motion',
      projetosOk &&
        pistaHomeOk &&
        slotEstavel &&
        anim.clicked &&
        !anim.reduced &&
        anim.expanded === 'true' &&
        anim.h1 > anim.h0 &&
        anim.distinctIntermediates >= 2 &&
        rmOn.matches &&
        red.clicked &&
        red.reduced &&
        red.expanded === 'true' &&
        red.intermediates === 0 &&
        (red.framesToFinal ?? 99) <= 2 &&
        Math.abs(red.h1 - anim.h1) <= 1 &&
        !rmOff.matches
        ? 'PASS'
        : 'FAIL',
      // projetos primeiro: a linha do log corta em 400 caracteres.
      {
        projetos,
        home,
        slotEstavel,
        comMotion: anim,
        reducedMotion: { emulacao: rmOn, ...red },
        desligado: rmOff,
      },
    )

    // ================= 5. Ctrl+J / Ctrl+Shift+J =================
    phase = 'ctrl-j'
    await goArea('projects')
    await ensurePistaExpanded(false)
    await sleep(600)
    await blur()
    const before = await page.evaluate(() => document.activeElement?.tagName ?? null)
    await page.keyboard.press('Control+j')
    await sleep(700)
    const open1 = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null
      const d = document.querySelector('[data-testid="pista-dock"]')
      return {
        expanded: d?.getAttribute('data-expanded'),
        focusInDock: !!(a && d?.contains(a)),
        focusOnCard: !!a?.hasAttribute('data-pista-card-main'),
        focusText: (a?.getAttribute('aria-label') ?? '').slice(0, 30),
      }
    })
    await shot('30-ctrl-j-abre')
    await page.keyboard.press('Control+j')
    await sleep(700)
    const close1 = await page.evaluate(() => ({
      expanded: document.querySelector('[data-testid="pista-dock"]')?.getAttribute('data-expanded'),
      focusInDock: !!document.activeElement?.closest('[data-testid="pista-dock"]'),
    }))
    await ensurePistaExpanded(false)
    await blur()
    await page.keyboard.press('Control+Shift+KeyJ')
    await sleep(800)
    const crew = await page.evaluate(() => ({
      crewDock: document.querySelectorAll('[data-testid="crew-dock"]').length,
      inCrew: !!document.activeElement?.closest('[data-testid="crew-dock"]'),
      focusText: (document.activeElement?.textContent ?? '').trim().slice(0, 40),
    }))
    await shot('31-ctrl-shift-j-equipe')
    await page.keyboard.press('Escape')
    await closeOverlays(page)
    item(
      '5-ctrl-j',
      open1.expanded === 'true' && open1.focusOnCard && close1.expanded === 'false' && crew.inCrew
        ? 'PASS'
        : 'FAIL',
      { focoAntes: before, ctrlJ1: open1, ctrlJ2: close1, ctrlShiftJ: crew, semFilha: noCrew },
    )

    // Caso de borda a 900 px: a faixa transborda; o Ctrl+J pousa no 1º card, que
    // está sempre na 1ª linha, nunca num card inerte que desceu.
    phase = 'ctrl-j-900'
    await setWin(900, 1000)
    await goArea('projects')
    await ensurePistaExpanded(false)
    await sleep(600)
    await blur()
    await page.keyboard.press('Control+j')
    await sleep(800)
    const faixa = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null
      const d = document.querySelector('[data-testid="pista-dock"]')
      const chip = a?.closest('[data-strip-chip]') as HTMLElement | null
      const first = d?.querySelector('[data-strip-chip]')
      const sc = d?.querySelector('[data-testid="session-strip-scroll"]')?.getBoundingClientRect()
      const r = chip?.getBoundingClientRect()
      return {
        expanded: d?.getAttribute('data-expanded'),
        focusOnCard: !!a?.hasAttribute('data-pista-card-main'),
        focusIsFirst: !!chip && chip === first,
        focusCardHidden: chip ? chip.hasAttribute('data-clipped-hidden') : null,
        focusCardInView: !!(
          r &&
          sc &&
          r.left >= sc.left - 1 &&
          r.right <= sc.right + 1 &&
          r.bottom <= sc.bottom + 1
        ),
        focusText: (a?.getAttribute('aria-label') ?? '').slice(0, 30),
      }
    })
    const layJ = (await pistaLayout(page)) as any
    await shot('32-ctrl-j-900')
    await page.keyboard.press('Control+j')
    await sleep(600)
    const faixa2 = await page.evaluate(() => ({
      expanded: document.querySelector('[data-testid="pista-dock"]')?.getAttribute('data-expanded'),
      focusInDock: !!document.activeElement?.closest('[data-testid="pista-dock"]'),
    }))
    item(
      '5b-ctrl-j-faixa',
      layJ.hidden?.length > 0 &&
        faixa.expanded === 'true' &&
        faixa.focusOnCard &&
        faixa.focusIsFirst &&
        faixa.focusCardHidden === false &&
        faixa.focusCardInView &&
        faixa2.expanded === 'false'
        ? 'PASS'
        : 'FAIL',
      { foraDaFaixa: layJ.hidden, ctrlJ1: faixa, ctrlJ2: faixa2 },
    )
    await setWin(1600, 1000)

    // ---- Regra do terminal: com o foco no xterm, Ctrl+J e Ctrl+Shift+J são do PTY ----
    phase = 'terminal'
    await goArea('projects')
    await ensurePistaExpanded(false)
    await sleep(500)
    const andaId = S['w2-anda'].id
    const andaCc = S['w2-anda'].ccSessionId
    // Pelo card, se inteiro na faixa; senão pela aba do dockview (o que vale aqui é o teclado).
    const viaCard = (await isClipped(card('w2-anda'))) === false
    if (viaCard) await card('w2-anda').click({ position: { x: 30, y: 12 }, timeout: ACT })
    else await page.locator('.dv-tab', { hasText: 'w2-anda' }).first().click({ timeout: ACT })
    await sleep(1200)
    const term = page.locator(`[data-session-id="${andaId}"] .xterm`).first()
    await term.waitFor({ state: 'visible', timeout: 8000 })
    await term.click({ timeout: ACT })
    await sleep(600)
    const termState = () =>
      page.evaluate((sid) => {
        const a = document.activeElement as HTMLElement | null
        const crewEl = document.querySelector('[data-testid="crew-dock"]')
        return {
          pista:
            document.querySelector('[data-testid="pista-dock"]')?.getAttribute('data-expanded') ??
            null,
          crewExpanded: crewEl?.getAttribute('data-expanded') ?? null,
          inCrew: !!a?.closest('[data-testid="crew-dock"]'),
          inPista: !!a?.closest('[data-testid="pista-dock"]'),
          inXterm: !!a?.closest('.xterm'),
          xtermDaSessao: a?.closest('[data-session-id]')?.getAttribute('data-session-id') === sid,
          active: a ? `${a.tagName}.${(a.className || '').toString().slice(0, 28)}` : null,
        }
      }, andaId)
    const t0 = await termState()
    const k0 = ctrlJBytes(andaCc)
    await page.keyboard.press('Control+j')
    await sleep(900)
    const t1 = await termState()
    const k1 = ctrlJBytes(andaCc)
    await shot('33-terminal-ctrl-j')
    await page.keyboard.press('Control+Shift+KeyJ')
    await sleep(900)
    const t2 = await termState()
    const k2 = ctrlJBytes(andaCc)
    await shot('34-terminal-ctrl-shift-j')
    // Fora do xterm, na mesma tela: as duas teclas agem.
    await blur()
    await page.keyboard.press('Control+j')
    await sleep(800)
    const o1 = await termState()
    await page.keyboard.press('Control+j')
    await sleep(700)
    const o2 = await termState()
    await blur()
    await page.keyboard.press('Control+Shift+KeyJ')
    await sleep(800)
    const o3 = await termState()
    const k3 = ctrlJBytes(andaCc)
    await page.keyboard.press('Escape')
    await closeOverlays(page)
    const dentroOk =
      t0.inXterm &&
      t0.xtermDaSessao &&
      t1.pista === t0.pista &&
      t1.inXterm &&
      !t1.inPista &&
      k0 !== null &&
      k1 === k0 + 1 &&
      t2.inXterm &&
      !t2.inCrew &&
      t2.crewExpanded === t0.crewExpanded
    const foraOk = o1.pista === 'true' && o1.inPista && o2.pista === 'false' && o3.inCrew
    item('5c-terminal', dentroOk && foraOk ? 'PASS' : 'FAIL', {
      abriuPor: viaCard ? 'card' : 'aba do dockview',
      dentro: { antes: t0, ctrlJ: t1, ctrlShiftJ: t2 },
      ctrlJBytesNaStub: { antes: k0, depoisCtrlJ: k1, depoisCtrlShiftJ: k2, depoisFora: k3 },
      fora: { ctrlJ1: o1, ctrlJ2: o2, ctrlShiftJ: o3 },
    })

    // ---- Função 8 do Pista: o destaque segue o painel ativo do dockview ----
    // Com 2+ painéis: ativa A pela aba → só o card de A tem data-focused; troca para
    // B → o destaque vai junto; volta para A. Depois fecha a aba de B (sessão comum:
    // o X só tira a aba) → card de B sem data-open, em text-dim, sessão viva.
    phase = 'aba-focada'
    await goArea('projects')
    await ensurePistaExpanded(true)
    await page.evaluate(() => {
      const w = window as any
      w.__foc = []
      const d = document.querySelector('[data-testid="pista-dock"]')!
      new MutationObserver((ms) => {
        for (const m of ms) {
          const el = m.target as HTMLElement
          if (!el.hasAttribute('data-strip-chip')) continue
          w.__foc.push(
            `${Math.round(performance.now())} ${(el.querySelector('[data-pista-card-main]')?.getAttribute('aria-label') ?? '').split(' · ')[0].slice(0, 12)} ${m.attributeName}=${el.getAttribute(m.attributeName!)}`,
          )
        }
      }).observe(d, {
        subtree: true,
        attributes: true,
        attributeFilter: ['data-focused', 'data-open'],
      })
    })
    const dvTab = (label: string) => page.locator('.dv-tab', { hasText: label }).first()
    const activeTabs = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.dv-groupview')].map(
          (g) =>
            `${g.classList.contains('dv-active-group') ? '*' : ''}${(g.querySelector('.dv-tab.dv-active-tab')?.textContent ?? '').trim().slice(0, 16)}`,
        ),
      )
    const cstate = (label: string) =>
      card(label)
        .evaluate((el) => ({
          open: el.getAttribute('data-open'),
          focused: el.getAttribute('data-focused'),
          dim: el.className.includes('text-text-dim'),
        }))
        .catch(() => null)
    const panels = await page.locator('.dv-tab').count()
    // Só abas de sessão comum (nunca a da filha: o X dela encerra) e à vista na faixa do dockview.
    const tabCands: string[] = []
    for (const l of ['w2-anda', 'w2-extra-a', 'w2-ocio', 'w2-extra-b', 'w2-mae'])
      if (
        tabCands.length < 2 &&
        (await dvTab(l)
          .isVisible()
          .catch(() => false))
      )
        tabCands.push(l)
    if (panels < 2 || tabCands.length < 2) {
      fn('08-aba-focada', 'N-A', {
        naoExercitavel: 'menos de 2 abas de sessão comum à vista no dockview',
        panels,
        tabCands,
      })
    } else {
      const [TA, TB] = tabCands
      await dvTab(TA).click({ timeout: ACT })
      await sleep(900)
      const sA = {
        focados: await focusedNames(),
        A: await cstate(TA),
        dockview: await activeTabs(),
      }
      await shot('50-aba-A-focada')
      await dvTab(TB).click({ timeout: ACT })
      await sleep(900)
      const sB = {
        focados: await focusedNames(),
        B: await cstate(TB),
        dockview: await activeTabs(),
      }
      await shot('51-aba-B-focada')
      await dvTab(TA).click({ timeout: ACT })
      await sleep(900)
      const sA2 = { focados: await focusedNames(), dockview: await activeTabs() }
      // Fecha a aba da B.
      await dvTab(TB).click({ timeout: ACT })
      await sleep(500)
      const closeBtn = dvTab(TB).locator('.dv-default-tab-action')
      const closeBtnCount = await closeBtn.count()
      if (closeBtnCount) {
        await dvTab(TB).hover()
        await closeBtn.first().click({ timeout: ACT })
      }
      await sleep(1200)
      const sC = {
        B: await cstate(TB),
        tabB: await dvTab(TB).count(),
        vivaB: (await live()).some((s) => s.id === S[TB].id),
      }
      await shot('52-aba-B-fechada', dock)
      const focLog = (await page.evaluate(() => (window as any).__foc)) as string[]
      const segue =
        sA.focados.length === 1 &&
        sA.focados[0] === TA &&
        sB.focados.length === 1 &&
        sB.focados[0] === TB &&
        sA2.focados.length === 1 &&
        sA2.focados[0] === TA &&
        sA.A?.open === 'true'
      const fechada = closeBtnCount > 0 && !sC.B?.open && !!sC.B?.dim && sC.tabB === 0 && sC.vivaB
      fn('08-aba-focada', segue && fechada ? 'PASS' : 'FAIL', {
        panels,
        abas: [TA, TB],
        focaA: sA,
        focaB: sB,
        voltaA: sA2,
        closeBtnCount,
        fechaB: sC,
        focLog: focLog.slice(0, 20),
      })
    }

    // ---- 5d. Equipe a 900 px: recolhe sozinha; reaberta à mão, fica aberta ----
    phase = 'equipe-900'
    await setWin(1600, 1000)
    await goArea('overview')
    await setSidebar(true)
    const crewNow = async () =>
      (await crewDock().count()) ? crewDock().getAttribute('data-expanded') : 'sem crew-dock'
    const rowW = () =>
      page.evaluate(() =>
        Math.round(
          document.querySelector('[data-content-row]')?.getBoundingClientRect().width ?? 0,
        ),
      )
    const e0 = { expanded: await ensureCrewExpanded(), row: await rowW() }
    await setWin(900, 1000)
    await sleep(800)
    const e1 = { expanded: await crewNow(), row: await rowW() }
    await shot('60-equipe-900-recolheu')
    if (await crewDock().count())
      await crewDock()
        .getByRole('button', { name: /^Equipe · / })
        .first()
        .click({ timeout: ACT })
        .catch(() => {})
    await sleep(700)
    const e2 = { expanded: await crewNow(), row: await rowW() }
    // Fica aberta: o tempo passa e a linha muda sem voltar acima de 720 px.
    await sleep(1500)
    await setWin(880, 1000)
    await sleep(800)
    const e3 = { expanded: await crewNow(), row: await rowW() }
    await shot('61-equipe-900-reaberta')
    item(
      '5d-equipe-900',
      e0.expanded === 'true' &&
        e1.expanded === 'false' &&
        e1.row < 720 &&
        e2.expanded === 'true' &&
        e3.expanded === 'true' &&
        e3.row < 720
        ? 'PASS'
        : 'FAIL',
      { cheiaAberta: e0, a900: e1, reabertaAMao: e2, depoisDe880: e3 },
    )
    await setWin(1600, 1000)

    // ---- 3d. toolbar sem sobreposição por elemento ----
    // breadcrumb, busca, chip/ponto "sua vez" (w2-espera espera), fila, uso e controles:
    // 900 px e cheia × sidebar expandida e recolhida × Projetos e Home.
    phase = 'toolbar'
    const tbRuns: any[] = []
    for (const W of WIDTHS) {
      await setWin(W.w, W.h)
      for (const sbExp of [true, false]) {
        await setSidebar(sbExp)
        for (const area of ['projects', 'overview']) {
          await goArea(area)
          await sleep(500)
          const r = (await toolbarRects(page)) as any
          tbRuns.push({ at: `${W.tag}-${sbExp ? 'sidebar' : 'sem-sidebar'}-${area}`, ...r })
          const hb = await page.locator('[data-titlebar]').boundingBox()
          if (hb)
            await shot(`70-toolbar-${W.tag}-${sbExp ? 'sidebar' : 'sem-sidebar'}-${area}`, {
              x: 0,
              y: 0,
              width: W.w,
              height: Math.ceil(hb.y + hb.height),
            })
        }
      }
    }
    await setSidebar(true)
    await setWin(1600, 1000)
    const tbRectBad = tbRuns.filter(
      (r) =>
        r.error ||
        r.overlaps?.length ||
        r.outside?.length ||
        !r.present?.chip ||
        !r.present?.busca ||
        !r.present?.breadcrumb ||
        !r.present?.controles ||
        r.compactOk === false,
    )
    item('3d-toolbar-retangulos', tbRectBad.length === 0 ? 'PASS' : 'FAIL', {
      combinacoes: tbRuns.length,
      problemas: tbRectBad.slice(0, 6),
      amostra: tbRuns.map(
        (r) =>
          `${r.at}: header ${r.headerW}px compacto=${r.headerCompact} chip=${r.chip?.compact ? 'ponto' : 'texto'}(${r.chip?.ariaLabel ?? r.chip?.text}) presentes=${Object.entries(
            r.present ?? {},
          )
            .filter(([, v]) => v)
            .map(([k]) => k)
            .join('+')} crumb="${r.breadcrumb?.visible}"`,
      ),
    })

    // ================= 6. Sidebar persistida =================
    phase = 'sidebar'
    const sbBtn = page.getByTestId('sidebar-collapse')
    const sbWidth = () =>
      page
        .getByTestId('shell-sidebar')
        .evaluate((el) => Math.round(el.getBoundingClientRect().width))
    await goArea('overview')
    const w0 = await sbWidth()
    if ((await sbBtn.getAttribute('aria-label')) !== 'Recolher barra lateral') await sbBtn.click()
    const formaExpandida = (await sidebarState(page)) as any
    await sbBtn.click({ timeout: ACT })
    await sleep(600)
    const wCollapsed = await sbWidth()
    await page.reload()
    await waitBoot()
    await requireFrames('reload sidebar 1')
    await sleep(800)
    const afterReload1 = { label: await sbBtn.getAttribute('aria-label'), width: await sbWidth() }
    const formaRecolhida = (await sidebarState(page)) as any
    await shot('40-sidebar-recolhida-pos-reload')
    await sbBtn.click({ timeout: ACT })
    await sleep(600)
    await page.reload()
    await waitBoot()
    await requireFrames('reload sidebar 2')
    await sleep(800)
    const afterReload2 = { label: await sbBtn.getAttribute('aria-label'), width: await sbWidth() }
    // Chip de feature da filha depois do reload (índice reidratado).
    await goArea('overview')
    await ensurePistaExpanded(true)
    const kidAfter = dock.locator('[data-strip-chip][data-depth="1"]').first()
    const featureIndex = (await page.evaluate(() =>
      (window as any).api.sessions.listFeatureIndex(),
    )) as Array<{ sessionId?: string; id?: string }>
    notes.push(
      `chip de feature pós-reload: dock=${await dock.getByTestId('session-feature-chip').count()} ` +
        `filha no índice=${JSON.stringify(featureIndex).includes(kid.id)} filhaComCard=${await kidAfter.count()}`,
    )
    await shot('41-pista-pos-reload-feature', dock)
    const featurePos = {
      noDock: await dock.getByTestId('session-feature-chip').count(),
      naFilha: await kidAfter
        .getByTestId('session-feature-chip')
        .count()
        .catch(() => 0),
    }
    fn(
      '07-badges',
      badgesPre.nested > 0 &&
        badgesPre.crown > 0 &&
        badgesPre.provider.length > 0 &&
        featurePos.naFilha > 0
        ? 'PASS'
        : 'FAIL',
      { antesDoReload: badgesPre, featureDepoisDoReload: featurePos },
    )
    item(
      '6-sidebar',
      afterReload1.label === 'Expandir barra lateral' &&
        afterReload2.label === 'Recolher barra lateral'
        ? 'PASS'
        : 'FAIL',
      { w0, wCollapsed, afterReload1, afterReload2, sessoesVivasPosReload: (await live()).length },
    )
    // Item ativo sem barra, lista sem rolagem horizontal, badge do Room dentro do botão.
    const formaOk = (f: any) =>
      !f.error &&
      f.hScroll === false &&
      f.activeBars.length === 0 &&
      f.activePseudo.length === 0 &&
      (f.roomBadge === null || (f.roomBadge.insideButton && f.roomBadge.insideList))
    item('6b-sidebar-forma', formaOk(formaExpandida) && formaOk(formaRecolhida) ? 'PASS' : 'FAIL', {
      expandida: formaExpandida,
      recolhida: formaRecolhida,
    })

    // ================= 9. Home enxuta =================
    phase = 'home'
    const homeRuns: Record<string, unknown> = {}
    for (const W of WIDTHS) {
      await setWin(W.w, W.h)
      await goArea('overview')
      await sleep(900)
      homeRuns[W.tag] = await homeComposition(page)
    }
    await setWin(1600, 1000)
    // Os "Ver tudo" levam às áreas de onde os blocos saíram.
    const seeAll: Record<string, string | null> = {}
    for (const [sel, area] of [
      ['[data-testid="home-see-all"] button[data-area="metrics"]', 'metrics'],
      ['[data-testid="home-see-all"] button[data-area="features"]', 'features'],
      ['[data-testid="home-see-all"] button[data-area="objectives"]', 'objectives'],
      ['[data-testid="flags-see-all"]', 'tasks'],
    ] as const) {
      await goArea('overview')
      await sleep(500)
      const ok = await page
        .locator(sel)
        .first()
        .click({ timeout: ACT })
        .then(() => true)
        .catch(() => false)
      await sleep(700)
      seeAll[area] = ok ? await rail(area).getAttribute('aria-current') : 'sem link'
    }
    await goArea('overview')
    const homeOk = Object.values(homeRuns).every(
      (h: any) => h.allPresent && h.removedStillThere.length === 0,
    )
    item('9-home', homeOk && Object.values(seeAll).every((v) => v === 'page') ? 'PASS' : 'FAIL', {
      porLargura: homeRuns,
      verTudo: seeAll,
    })

    // ================= 10. Métricas: bloco Modelos =================
    phase = 'metricas'
    const metRuns: Record<string, any> = {}
    for (const W of WIDTHS) {
      await setWin(W.w, W.h)
      await goArea('metrics')
      await page
        .locator('section[aria-label="Modelos"]')
        .waitFor({ state: 'visible', timeout: 20_000 })
        .catch(() => notes.push(`Métricas ${W.tag}: bloco Modelos não apareceu em 20 s`))
      await sleep(600)
      metRuns[W.tag] = await metricsModels(page)
      await shot(`80-metricas-${W.tag}`)
    }
    await setWin(1600, 1000)
    await goArea('overview')
    item(
      '10-metricas',
      Object.values(metRuns).every((m) => !m.error && m.layoutOk) ? 'PASS' : 'FAIL',
      metRuns,
    )

    // ================= 7. desempenho na Home =================
    phase = 'perf'
    await goArea('overview')
    await sleep(1500)
    await installPerfProbe(page)
    await markPerf(page, 'home-live')
    await sleep(PERF_MS)
    const raw = await collectPerf(page)
    const sum = summarizePerf(raw).find((p) => p.phase === 'home-live')
    await sleep(500)
    const mainLines = parsePerfLines(mainOutput()).filter((l) => l.phase === 'home-live')
    const lag = mainLines.map((l) => l.lagMs)
    // Regra da trilha: na Home, nenhum long task acima de 50 ms.
    const homeLongOk = !!sum && (sum.longTasks?.maxMs ?? 0) <= 50
    item('7-perf', homeLongOk ? 'PASS' : 'FAIL', {
      durationMs: sum?.durationMs,
      longTasks: sum?.longTasks,
      mainWindows: mainLines.length,
      lagMs: lag,
      lagMaxMs: lag.length ? Math.max(...lag.map((l) => l.max)) : null,
      lagP99MaxMs: lag.length ? Math.max(...lag.map((l) => l.p99)) : null,
      cpu: mainLines.map((l) => l.cpu),
    })

    // 7b. Mais 30 s da Home ociosa, agora com CPU profile, para atribuir cada long
    // task a uma origem (handler de IPC, setInterval, rAF) e às funções de src/.
    // Fica separado da janela do 7-perf porque o profiler pesa um pouco no próprio
    // tempo das tasks. Com build `--sourcemap`, os frames voltam a src/arquivo:linha.
    phase = 'perf-profile'
    const prof = await startCpuProfile(page)
    await sleep(PERF_MS)
    const perfEnd = await page.evaluate(() => performance.now())
    const profile = await stopCpuProfile(prof)
    const rawProf = await peekPerf(page)
    const tarefas = rawProf.longTasks.filter((t) => t.start >= prof.perfAt && t.start <= perfEnd)
    const atrib = attributeLongTasks(profile, prof.perfAt, tarefas)
    const profDir = join(REPO_ROOT, '.cm-drive', 'profiles')
    mkdirSync(profDir, { recursive: true })
    writeFileSync(join(profDir, 'home-idle.cpuprofile'), JSON.stringify(profile))
    writeFileSync(join(profDir, 'home-idle-attribution.json'), JSON.stringify(atrib, null, 2))
    item('7b-perf-profile', tarefas.length === 0 || atrib.every((a) => a.sampledMs > 0) ? 'PASS' : 'FAIL', {
      longTasks: tarefas.length,
      maxMs: tarefas.length ? Math.round(Math.max(...tarefas.map((t) => t.duration))) : 0,
      acimaDe50: atrib.filter((a) => a.durationMs > 50),
      arquivo: '.cm-drive/profiles/home-idle-attribution.json',
    })
  }

  // ================= 3. temas × larguras =================
  // A 900 px a Equipe recolhe sozinha (linha < 720 px): a Home é medida assim; na
  // largura cheia ela é aberta (o caso mais apertado ali).
  phase = 'temas'
  const themeRuns: Record<string, unknown> = {}
  for (const theme of THEMES) {
    await page.evaluate((id) => (window as any).api.prefs.set('theme', { presetId: id }), theme)
    await page.reload()
    await waitBoot()
    await requireFrames(`tema ${theme}`)
    await sleep(900)
    const applied = await page.evaluate(() => ({
      scheme: document.documentElement.dataset.scheme,
      bg: document.documentElement.style.getPropertyValue('--color-bg'),
    }))
    themeRuns[theme] = { applied, widths: {} as Record<string, unknown> }
    for (const W of WIDTHS) {
      phase = `tema-${theme}-${W.tag}`
      const inner = await setWin(W.w, W.h)
      await goArea('overview')
      const crewExp =
        W.tag === 'full'
          ? await ensureCrewExpanded()
          : (await crewDock().count())
            ? await crewDock().getAttribute('data-expanded')
            : 'sem crew-dock'
      await sleep(900)
      const tbHome = await toolbarOverlap()
      const home = await homeOverflow()
      await shot(`t-${theme}-${W.tag}-1-home`)
      await goArea('projects')
      await ensurePistaExpanded(false)
      await sleep(700)
      const tbProj = await toolbarOverlap()
      const dv = await dockviewTabs()
      await shot(`t-${theme}-${W.tag}-2-projetos`)
      measures.push({ theme, w: W.tag, crewExp, tbHome, tbProj, home, dv })
      await blur()
      await page.keyboard.press('Control+k')
      const pal = await page
        .getByPlaceholder('Buscar ações, projetos, repos…')
        .waitFor({ state: 'visible', timeout: 5000 })
        .then(() => true)
        .catch(() => false)
      await sleep(400)
      await shot(`t-${theme}-${W.tag}-3-palette`)
      await page.keyboard.press('Escape')
      await sleep(300)
      ;(themeRuns[theme] as any).widths[W.tag] = { inner, palette: pal }
    }
  }
  const themeShots = shotsTaken.filter((s) => s.name.startsWith('t-'))
  const allPal = Object.values(themeRuns).every((t: any) =>
    Object.values(t.widths).every((w: any) => w.palette),
  )
  item('3-temas', themeShots.length === THEMES.length * 6 && allPal ? 'PASS' : 'FAIL', {
    shots: themeShots.length,
    runs: themeRuns,
    pngs: themeShots.map((s) => `${s.name}:${s.png.w}x${s.png.h}`),
  })
  const tbBad = measures.flatMap((m) =>
    [
      ['home', m.tbHome],
      ['projetos', m.tbProj],
    ]
      .filter(([, t]: any) => t.error || t.overlaps.length || t.outside.length || t.headerScroll)
      .map(([where, t]: any) => ({ at: `${m.theme}-${m.w}-${where}`, ...t })),
  )
  item('3a-toolbar', tbBad.length === 0 ? 'PASS' : 'FAIL', {
    combinacoes: measures.length * 2,
    problemas: tbBad.slice(0, 6),
    amostra900: measures
      .filter((m) => m.w === 'w900')
      .map((m) => ({ t: m.theme, grupos: m.tbProj.groups, buscaComTexto: m.tbProj.searchText })),
  })
  const homeBad = measures.filter(
    (m) =>
      m.home.error || m.home.hScroll || m.home.outrosComRolagemX.length || m.home.tower?.cortada,
  )
  const crewByWidth = measures.every((m) =>
    m.w === 'w900' ? m.home.crew?.expanded === 'false' : m.home.crew?.expanded === 'true',
  )
  item('3b-home-rolagem', homeBad.length === 0 && crewByWidth ? 'PASS' : 'FAIL', {
    problemas: homeBad.map((m) => ({ at: `${m.theme}-${m.w}`, ...m.home })),
    equipeEsperada: '900: recolhida (automática) · cheia: aberta',
    porLargura: measures.map(
      (m) =>
        `${m.theme}-${m.w}: home ${m.home.homeW}px scroll ${m.home.scrollW}/${m.home.clientW} crew=${m.home.crew?.expanded}/${m.home.crew?.w} cols=${JSON.stringify(m.home.colunas)}`,
    ),
  })
  const paper = measures.filter((m) => m.theme === 'paper')
  item(
    '3c-claro-dockview',
    paper.length > 0 &&
      paper.every((m) => !m.dv.error && m.dv.stripLum > 0.6 && (m.dv.minContrast ?? 0) >= 4.5)
      ? 'PASS'
      : paper.length
        ? 'FAIL'
        : 'N-A',
    {
      claro: paper.map((m) => ({ w: m.w, ...m.dv })),
      escuros: measures
        .filter((m) => m.theme !== 'paper')
        .map((m) => `${m.theme}-${m.w}: faixa ${m.dv.stripBg} contraste mín ${m.dv.minContrast}`),
    },
  )

  phase = 'fim'
  const known = consoleErrors.filter((e) => /dockview: failed to deserialize layout/.test(e.text))
  const others = consoleErrors.filter((e) => !/dockview: failed to deserialize layout/.test(e.text))
  item('8-console', others.length === 0 ? 'PASS' : 'FAIL', {
    total: consoleErrors.length,
    consoleError: consoleErrors.filter((e) => e.kind === 'console.error').length,
    pageerror: consoleErrors.filter((e) => e.kind === 'pageerror').length,
    dockviewPreExistente: known.map((e) => e.phase),
    outros: others.slice(0, 20),
  })
  await finish(0)
} catch (e) {
  let err = e as Error
  if (!(err instanceof NoFrames)) {
    const n = await frames().catch(() => -1)
    const win = await app
      .evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0]
        return {
          visible: w.isVisible(),
          minimized: w.isMinimized(),
          focused: w.isFocused(),
          bounds: w.getBounds(),
        }
      })
      .catch(() => null)
    const vis = await page.evaluate(() => document.visibilityState).catch(() => null)
    notes.push(`quadros no erro: ${n} · janela ${JSON.stringify(win)} · visibility ${vis}`)
    if (n === 0) err = new NoFrames(`sem quadros (erro original: ${err.message.split('\n')[0]})`)
  }
  notes.push(
    `${err instanceof NoFrames ? 'RODADA INVÁLIDA' : 'erro'} em ${phase}: ${err.message.split('\n')[0]}`,
  )
  if (!(err instanceof NoFrames)) await shot(`zz-falha-${phase}`).catch(() => null)
  await finish(err instanceof NoFrames ? 3 : 1)
}
