// Capturas para a revisão de design da Wave 2 (shell): Pista (recolhido,
// expandido e com o menu "⋯" aberto), Home, Sidebar, toolbar e Métricas (bloco
// Modelos ao lado dos totais) nos 5 temas de src/lib/themes.ts, a 900 px e na
// largura cheia, mais os estados de interação do Pista (hover, foco de teclado,
// transição de expandir). DR_THEMES=slate,paper limita os temas.
//
// Perfil LIMPO: um boot de bootstrap cria o app.db num userData vazio; depois o
// cenário semeia só dados fictícios (1 projeto "Demo", repos descartáveis no
// tmpdir, tarefas/feature/objetivo pelo MCP do próprio app) e stubs do claude e
// do codex num HOME fake. Nenhuma cópia do perfil real.
//
// Rodar (com out/ buildado e nativos na ABI do Electron), sem pipe na saída:
//   npx tsx e2e/scenarios/wave2-design-review.ts > <log> 2>&1
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CDPSession, ElectronApplication, Locator } from 'playwright'
import { cleanCopy, closeOverlays, mcpAs } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { queryDb } from '../driver/inspect'
import { REPO_ROOT, launchApp, writeCopyPrefs } from '../driver/launch'
import { writeRoomClaudeStub } from '../driver/room-stub'
import {
  dockviewTabs,
  homeOverflow,
  metricsModels,
  pistaLayout,
  toolbarOverlap,
  toolbarRects,
} from './wave2-measure'
import { CHILD_HIBERNATE_AFTER_MIN_PREF, HIBERNATE_AFTER_MIN_PREF } from '../../shared/hibernate'

const RUN_ID = Date.now()
const OUT = join(REPO_ROOT, '.cm-drive', 'screenshots', process.env.DR_OUT ?? 'wave2-design-review')
const SANDBOX = join(tmpdir(), `w2-design-${RUN_ID}`)
const UD = join(SANDBOX, 'userdata')
mkdirSync(OUT, { recursive: true })
mkdirSync(UD, { recursive: true })
// Ids de src/lib/themes.ts (PRESETS) e o nome curto dos arquivos.
const ALL_THEMES = [
  { id: 'slate', name: 'vacuo' },
  { id: 'forest', name: 'sinal' },
  { id: 'ocean', name: 'gelo' },
  { id: 'ember', name: 'papaia' },
  { id: 'paper', name: 'claro' },
] as const
const THEMES = process.env.DR_THEMES
  ? ALL_THEMES.filter((t) => process.env.DR_THEMES!.split(',').includes(t.id))
  : ALL_THEMES
const ALL_WIDTHS = [
  { tag: '900', w: 900, h: 1000 },
  { tag: 'cheia', w: 1600, h: 1000 },
] as const
// DR_WIDTHS=cheia limita as larguras (rodada curta).
const WIDTHS = process.env.DR_WIDTHS
  ? ALL_WIDTHS.filter((w) => process.env.DR_WIDTHS!.split(',').includes(w.tag))
  : ALL_WIDTHS
const ACT = 8000

const notes: string[] = []
const measures: Array<Record<string, unknown>> = []
const files: Array<{ name: string; w: number; h: number }> = []
const say = (m: string) => console.log(`[dr] ${m}`)
type Status = 'PASS' | 'FAIL' | 'N-A'
const checks: Record<string, { status: Status; evidence: unknown }> = {}
const check = (k: string, status: Status, evidence: unknown) => {
  checks[k] = { status, evidence }
  say(`${status} ${k} ${JSON.stringify(evidence).slice(0, 400)}`)
}

// ---------------- sandbox ----------------
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' })
const REPOS = [
  'demo-api',
  'demo-web',
  'demo-infra',
  'demo-docs',
  'demo-codex',
  'demo-espera',
  'demo-filha',
]
for (const r of REPOS) {
  const d = join(SANDBOX, 'repos', r)
  mkdirSync(d, { recursive: true })
  git(d, 'init', '-q')
  writeFileSync(join(d, 'README.md'), 'x\n')
  git(d, 'add', '.')
  git(d, 'commit', '-qm', 'init')
}
const fake = createFakeHome({ parentDir: SANDBOX })
const roomStub = writeRoomClaudeStub(
  fake,
  join(REPO_ROOT, 'shared/tui/__fixtures__/claude-2.1.286-permission-bash.ansi'),
)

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
  `SELECT (SELECT COUNT(*) FROM projects) + (SELECT COUNT(*) FROM tasks) + (SELECT COUNT(*) FROM features) + (SELECT COUNT(*) FROM objectives) AS n`,
)
notes.push(`linhas de projeto/tarefa/feature/objetivo no perfil recém-criado: ${preexisting[0]?.n}`)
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
  'session.defaultPaneMode': JSON.stringify('terminal'),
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
async function shot(
  name: string,
  opts: { clip?: { x: number; y: number; width: number; height: number } } = {},
) {
  try {
    await page.screenshot({ path: join(OUT, name), timeout: 10_000, ...opts })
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
// DR_GALLERY=1: na galeria (paleta → "Design system"), a linha de estados do
// Button (primário desabilitado) e o anel de foco de teclado sobre o primário.
async function galleryShots(theme: string) {
  await page.keyboard.press('Control+K')
  await sleep(400)
  await page.keyboard.type('Design system')
  await sleep(400)
  await page.keyboard.press('Enter')
  const disabled = page.getByRole('button', { name: 'primary disabled' }).first()
  await disabled.scrollIntoViewIfNeeded({ timeout: 8000 })
  await sleep(600)
  const row = disabled.locator('xpath=..')
  await shot(`galeria-${theme}-desabilitados.png`, { clip: await boxOf(row) })
  const primary = page.getByRole('button', { name: 'primary', exact: true }).first()
  await primary.scrollIntoViewIfNeeded({ timeout: 5000 })
  await primary.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await sleep(300)
  const pad = 12
  const b = await boxOf(primary.locator('xpath=..'))
  const focusVisible = await primary.evaluate((el) => el.matches(':focus-visible'))
  notes.push(`galeria ${theme}: primário com :focus-visible = ${focusVisible}`)
  await shot(`galeria-${theme}-foco-primario.png`, {
    clip: { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.width + 2 * pad, height: b.height + 2 * pad },
  })
  await page.keyboard.press('Escape')
  await sleep(300)
  await closeOverlays(page).catch(() => {})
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
// O nome do card é o começo do aria-label do botão que o cobre ("<nome> · <estado>").
const card = (label: string) =>
  dock
    .locator('[data-strip-chip]')
    .filter({ has: page.locator(`[data-pista-card-main][aria-label^="${label} · "]`) })
    .first()
// Sem rolagem no Pista: o que desceu de linha fica inerte (data-clipped-hidden).
const isClipped = (label: string) =>
  card(label)
    .evaluate((el) => el.hasAttribute('data-clipped-hidden'))
    .catch(() => null)
// 1º card inteiro na faixa que não é mãe marcada (alvo do hover).
const firstPlainCard = () =>
  dock.locator('[data-strip-chip]:not([data-clipped-hidden]):not([data-pinned-mother])').first()
async function ensurePista(want: boolean) {
  if (((await dock.getAttribute('data-expanded')) === 'true') !== want) {
    await page.getByTestId('pista-toggle').click({ timeout: ACT })
    await sleep(600)
  }
}
// O "⋯" do Pista: filtro de foco, seletor e a dica do Ctrl+J moram nele.
async function openPistaMenu(): Promise<boolean> {
  const btn = page.getByTestId('pista-menu')
  if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click({ timeout: ACT })
  return page
    .getByTestId('session-strip-focus-toggle')
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false)
}
type Live = {
  id: string
  ccSessionId: string | null
  status: string
  provider?: string
  repo: { id: string } | null
}
const live = () =>
  page.evaluate(() => (window as any).api.sessions.listLiveGlobal()) as Promise<Live[]>
const stubPid = (cc: string) =>
  fake.readSessionFiles().find((f) => f.data.sessionId === cc)?.data.pid ?? null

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
function transcript(cc: string, text: string) {
  const dir = join(fake.home, '.claude', 'projects', 'demo')
  mkdirSync(dir, { recursive: true })
  const ts = new Date().toISOString()
  writeFileSync(
    join(dir, `${cc}.jsonl`),
    [
      {
        type: 'user',
        uuid: 'u0',
        sessionId: cc,
        timestamp: ts,
        message: { role: 'user', content: 'roda a suíte' },
      },
      {
        type: 'assistant',
        uuid: 'a0',
        sessionId: cc,
        timestamp: ts,
        message: {
          id: 'm0',
          role: 'assistant',
          model: 'claude-e2e',
          content: [{ type: 'text', text }],
        },
      },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n',
  )
}

// Home inteira: o conteúdo rola dentro de um container, então a janela é
// emulada (CDP) na altura do conteúdo antes do print.
async function homeFull(name: string, w: number) {
  const need = await page.evaluate(() => {
    const main = [...document.querySelectorAll('main')].find((m) =>
      m.className.includes('@container/home'),
    )
    const sc = main?.firstElementChild as HTMLElement | undefined
    return sc ? Math.ceil(innerHeight + sc.scrollHeight - sc.clientHeight) : innerHeight
  })
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: need,
      deviceScaleFactor: 0,
      mobile: false,
    })
    await sleep(900)
    await shot(name)
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
    await cdp.detach().catch(() => {})
    await sleep(700)
  }
  return need
}

// Transição de expandir: 3 quadros (antes, ~100 ms, fim) e um GIF, a partir do
// screencast do CDP (quadros com carimbo de tempo).
async function transition(prefix: string) {
  await goArea('projects')
  await ensurePista(false)
  await blur()
  await sleep(600)
  const dockBox = await boxOf(dock)
  const inner = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
  const cdp: CDPSession = await page.context().newCDPSession(page)
  const got: Array<{ t: number; data: string }> = []
  cdp.on('Page.screencastFrame', (f: any) => {
    got.push({ t: f.metadata.timestamp * 1000, data: f.data })
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  await sleep(500)
  const anims0 = await page.evaluate(() => document.getAnimations().length)
  const tToggle = Date.now()
  await page.getByTestId('pista-toggle').click({ timeout: ACT })
  await sleep(100)
  const anims100 = await page.evaluate(() =>
    document
      .getAnimations()
      .map(
        (a) => `${(a as any).transitionProperty ?? (a as any).animationName ?? a.constructor.name}`,
      ),
  )
  await sleep(1000)
  await cdp.send('Page.stopScreencast').catch(() => {})
  await cdp.detach().catch(() => {})
  const dir = join(SANDBOX, `frames-${prefix}`)
  mkdirSync(dir, { recursive: true })
  const seq = got.filter((f) => f.t >= tToggle - 450)
  if (!seq.length) {
    notes.push(`${prefix}: screencast sem quadros`)
    return
  }
  const before = [...got].reverse().find((f) => f.t < tToggle) ?? seq[0]
  const mid = seq.reduce((a, b) =>
    Math.abs(b.t - (tToggle + 100)) < Math.abs(a.t - (tToggle + 100)) ? b : a,
  )
  const end = seq[seq.length - 1]
  // Recorte: a faixa de baixo da janela, do topo do dock expandido para baixo.
  const expandedTop = (await boxOf(dock)).y
  const top = Math.max(0, Math.min(dockBox.y, expandedTop) - 24)
  const write = (f: { data: string }, name: string) => {
    const raw = join(dir, `${name}.raw.png`)
    writeFileSync(raw, Buffer.from(f.data, 'base64'))
    const { w: fw, h: fh } = pngSize(raw)
    const k = fw / inner.w
    const y = Math.round(top * k)
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-i',
      raw,
      '-vf',
      `crop=${fw}:${fh - y}:0:${y}`,
      join(OUT, name),
    ])
    record(name)
  }
  write(before, `${prefix}-1-antes.png`)
  write(mid, `${prefix}-2-meio-${Math.round(mid.t - tToggle)}ms.png`)
  write(end, `${prefix}-3-fim.png`)
  // GIF: os quadros na ordem, cada um com a duração real até o seguinte.
  const list: string[] = []
  const all = [before, ...seq.filter((f) => f !== before)]
  for (const [i, f] of all.entries()) {
    const p = join(dir, `f${String(i).padStart(3, '0')}.png`)
    writeFileSync(p, Buffer.from(f.data, 'base64'))
    const next = all[i + 1]
    const dur = next ? Math.max(0.02, (next.t - f.t) / 1000) : 0.8
    list.push(`file '${p}'`, `duration ${dur.toFixed(3)}`)
  }
  list.push(`file '${join(dir, `f${String(all.length - 1).padStart(3, '0')}.png`)}'`)
  writeFileSync(join(dir, 'list.txt'), list.join('\n') + '\n')
  const { w: fw } = pngSize(join(dir, 'f000.png'))
  const k = fw / inner.w
  const y = Math.round(top * k)
  try {
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      join(dir, 'list.txt'),
      '-vf',
      `crop=iw:ih-${y}:0:${y},scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse`,
      '-loop',
      '0',
      join(OUT, `${prefix}.gif`),
    ])
    files.push({ name: `${prefix}.gif`, w: 1000, h: 0 })
  } catch (e) {
    notes.push(`${prefix}: gif falhou: ${(e as Error).message.split('\n')[0]}`)
  }
  notes.push(
    `${prefix}: ${got.length} quadros no screencast, ${seq.length} desde o toggle; animações antes=${anims0}, a 100 ms=${JSON.stringify(anims100)}`,
  )
}

let exitCode = 0
try {
  await setWin(1600, 1000)
  await waitBoot()
  await requireFrames('boot')
  const projects = await page.evaluate(() =>
    (window as any).api.projects?.list?.().catch?.(() => null),
  )
  notes.push(
    `projetos no app: ${JSON.stringify((projects ?? []).map?.((p: any) => p.name) ?? projects)}`,
  )

  // Sessões: só stubs.
  const S: Record<string, Live> = {}
  for (const r of ['demo-api', 'demo-web', 'demo-infra', 'demo-docs']) S[r] = await spawn(r)
  S['demo-codex'] = await spawn('demo-codex', 'codex')
  S['demo-espera'] = await spawn('demo-espera')
  await waitFor('stubs', async () =>
    ['demo-api', 'demo-web', 'demo-infra', 'demo-docs', 'demo-espera'].every(
      (r) => stubPid(S[r].ccSessionId ?? '') !== null,
    ),
  )
  transcript(S['demo-web'].ccSessionId!, 'Rodando a suíte de testes do módulo de pagamentos…')
  await setStatus(S['demo-api'], 'idle')
  await setStatus(S['demo-docs'], 'idle')
  await setStatus(S['demo-infra'], 'busy')
  await setStatus(S['demo-web'], 'busy')
  await page.evaluate(
    (id) => (window as any).api.sessions.write(id, 'PEDE-PERMISSAO\r'),
    S['demo-espera'].id,
  )
  await waitFor(
    'espera waiting',
    async () => (await live()).find((r) => r.id === S['demo-espera'].id)?.status === 'waiting',
  )

  // Dados fictícios pelo MCP do próprio app.
  const mcp = await mcpAs(UD, fake.root, S['demo-api'].id)
  const call = async (tool: string, args: Record<string, unknown>) => {
    try {
      return (await mcp.call(tool, args)) as any
    } catch (e) {
      notes.push(`${tool} falhou: ${(e as Error).message.split('\n')[0]}`)
      return null
    }
  }
  const DAY = 86_400_000
  await call('objective_create', { title: 'Lançar o novo shell', kind: 'okr' })
  const feat = await call('feature_create', {
    projectId: 'demo',
    title: 'Pista no rodapé',
    status: 'in-progress',
  })
  await call('feature_create', {
    projectId: 'demo',
    title: 'Toolbar unificada',
    status: 'in-progress',
  })
  await call('task_create', {
    title: 'Revisar a toolbar a 900 px',
    dueDate: NOW - 2 * DAY,
    priority: 'high',
  })
  await call('task_create', {
    title: 'Contraste das abas no tema Claro',
    dueDate: NOW - DAY,
    priority: 'medium',
  })
  await call('task_create', {
    title: 'Gravar o GIF da transição do Pista',
    status: 'in_progress',
    dueDate: NOW + 3 * DAY,
  })
  await call('task_create', {
    title: 'Documentar o atalho Ctrl+J',
    status: 'todo',
    dueDate: NOW + 6 * DAY,
  })
  const featureId = feat?.feature?.id ?? feat?.structuredContent?.feature?.id ?? null
  notes.push(`feature semeada: ${featureId ?? JSON.stringify(feat).slice(0, 160)}`)
  const hand = await call('session_handoff', {
    targetRepo: 'demo-filha',
    fromRepo: 'demo-api',
    task: 'Revisar o contraste do tema Claro',
    mode: 'plan',
    ...(featureId ? { featureId } : {}),
    force: true,
    forceReason: 'captura de design',
  })
  await waitFor('filha viva', async () => {
    const hs = (await page.evaluate(() => (window as any).api.handoffs.list())) as Array<{
      id: string
      childSessionId: string | null
    }>
    const sid = hs.find((h) => h.id === hand?.handoffId)?.childSessionId
    const kid = sid ? (await live()).find((s) => s.id === sid && !!s.ccSessionId) : undefined
    return !!kid && stubPid(kid.ccSessionId!) !== null
  })
  await closeOverlays(page)

  // Mãe marcada (coroa + seção Mães) pelo menu de contexto do card.
  await goArea('overview')
  await ensurePista(true)
  await sleep(400)
  // Sem rolagem: só dá para abrir o menu de um card inteiro na faixa.
  const apiFora = await isClipped('demo-api')
  if (apiFora === false) {
    await card('demo-api').click({ button: 'right', timeout: ACT })
    await sleep(400)
    const marcar = page.locator('div.fixed.min-w-40 button', { hasText: 'Marcar como mãe' }).first()
    if (await marcar.count()) await marcar.click({ timeout: ACT })
    else await page.keyboard.press('Escape')
    await sleep(800)
  } else notes.push(`demo-api fora da faixa (${apiFora}): sem mãe marcada nas capturas`)
  // Reload: o índice de features e a Home rehidratam com os dados semeados.
  await page.reload()
  await waitBoot()
  await requireFrames('reload pós-seed')
  await sleep(1500)
  notes.push(`sessões vivas: ${(await live()).map((s) => `${s.repo?.id}:${s.status}`).join(', ')}`)

  for (const T of THEMES) {
    await page.evaluate((id) => (window as any).api.prefs.set('theme', { presetId: id }), T.id)
    await page.reload()
    await waitBoot()
    await requireFrames(`tema ${T.id}`)
    await sleep(1200)
    for (const W of WIDTHS) {
      await setWin(W.w, W.h)
      const sfx = `${T.name}-${W.tag}`
      // 1. Projetos, Pista recolhido
      await goArea('projects')
      await ensurePista(false)
      await sleep(700)
      await shot(`projetos-${sfx}-pista-recolhido.png`)
      const tbProj = await toolbarOverlap(page)
      const tbRectsProj = await toolbarRects(page)
      const pistaProj = await pistaLayout(page)
      const dv = await dockviewTabs(page)
      // 6. toolbar (recorte do header), na tela de Projetos
      const hb = await boxOf(page.locator('[data-titlebar]'))
      await shot(`toolbar-${sfx}-projetos.png`, {
        clip: { x: 0, y: 0, width: W.w, height: Math.ceil(hb.height) },
      })
      // 2. Home, Pista expandido
      await goArea('overview')
      await ensurePista(true)
      await sleep(900)
      // A 900 px a Equipe recolhe sozinha (linha < 720 px) e fica assim; na largura
      // cheia ela é aberta, o caso mais apertado da Home ali.
      const crewDock = page.getByTestId('crew-dock').first()
      if (
        W.tag === 'cheia' &&
        (await crewDock.count()) &&
        (await crewDock.getAttribute('data-expanded')) !== 'true'
      ) {
        await crewDock.locator('button').first().click({ timeout: ACT })
        await sleep(600)
      }
      const tbHome = await toolbarOverlap(page)
      const tbRectsHome = await toolbarRects(page)
      const home = await homeOverflow(page)
      const pistaHome = await pistaLayout(page)
      measures.push({ at: sfx, tbProj, tbHome, tbRectsProj, tbRectsHome, pistaProj, pistaHome, home, dv })
      const tbP = tbProj as any
      const tbH = tbHome as any
      const hm = home as any
      const d = dv as any
      say(
        `medida ${sfx}: toolbar sobreposições projetos=${tbP.overlaps?.length ?? tbP.error} home=${tbH.overlaps?.length ?? tbH.error} fora=${(tbP.outside?.length ?? 0) + (tbH.outside?.length ?? 0)} · home ${hm.homeW}px rolagemX=${hm.hScroll} outros=${JSON.stringify(hm.outrosComRolagemX)} torreCortada=${hm.tower?.cortada} crew=${hm.crew?.expanded} · abas faixa=${d.stripBg} lum=${d.stripLum} contrasteMin=${d.minContrast}`,
      )
      if (tbP.overlaps?.length || tbH.overlaps?.length)
        say(
          `sobreposições ${sfx}: ${JSON.stringify([...(tbP.overlaps ?? []), ...(tbH.overlaps ?? [])].slice(0, 6))}`,
        )
      await shot(`home-${sfx}-pista-expandido.png`)
      await shot(`toolbar-${sfx}-home.png`, {
        clip: { x: 0, y: 0, width: W.w, height: Math.ceil(hb.height) },
      })
      // 3. Home inteira
      const fullH = await homeFull(`home-inteira-${sfx}.png`, W.w)
      notes.push(`home-inteira-${sfx}: altura ${fullH}px`)
      await setWin(W.w, W.h)
      // 4/5. sidebar expandida e recolhida (recorte: sidebar + 320 px de conteúdo)
      const sb = page.getByTestId('shell-sidebar')
      const btn = page.getByTestId('sidebar-collapse')
      if ((await btn.getAttribute('aria-label')) !== 'Recolher barra lateral') {
        await btn.click()
        await sleep(600)
      }
      let sbw = (await boxOf(sb)).width
      await shot(`sidebar-${sfx}-expandida.png`, {
        clip: { x: 0, y: 0, width: Math.ceil(sbw + 320), height: W.h },
      })
      await btn.click({ timeout: ACT })
      await sleep(700)
      sbw = (await boxOf(sb)).width
      await shot(`sidebar-${sfx}-recolhida.png`, {
        clip: { x: 0, y: 0, width: Math.ceil(sbw + 320), height: W.h },
      })
      await btn.click({ timeout: ACT })
      await sleep(700)
      // 7. Métricas: bloco Modelos ao lado dos totais (empilha abaixo de 1024 px)
      await goArea('metrics')
      const modelsBlock = page.locator('section[aria-label="Modelos"]')
      await modelsBlock
        .waitFor({ state: 'visible', timeout: 20_000 })
        .catch(() => notes.push(`metricas-${sfx}: bloco Modelos não apareceu em 20 s`))
      await sleep(700)
      const mm = await metricsModels(page)
      await shot(`metricas-${sfx}.png`)
      if (await modelsBlock.count()) {
        const row = await boxOf(modelsBlock.locator('xpath=..'))
        const x = Math.max(0, row.x - 16)
        const y = Math.max(0, row.y - 16)
        await shot(`metricas-${sfx}-modelos.png`, {
          clip: {
            x,
            y,
            width: Math.min(W.w, row.x + row.width + 16) - x,
            height: Math.min(W.h, row.y + row.height + 16) - y,
          },
        })
      }
      // 8. Pista com o menu "⋯" aberto (Projetos, Pista recolhido): recorte do
      // dock + painel do menu.
      await goArea('projects')
      await ensurePista(false)
      await sleep(500)
      const menuOpen = await openPistaMenu()
      await sleep(400)
      let menuShot = false
      if (menuOpen) {
        const panel = await boxOf(
          page.getByTestId('session-strip-focus-toggle').locator('xpath=..'),
        )
        const d = await boxOf(dock)
        const x = Math.max(0, Math.min(panel.x, d.x) - 16)
        const y = Math.max(0, Math.min(panel.y, d.y) - 16)
        const right = Math.min(W.w, Math.max(panel.x + panel.width, d.x + d.width) + 16)
        const bottom = Math.min(W.h, Math.max(panel.y + panel.height, d.y + d.height) + 16)
        await shot(`pista-menu-${sfx}.png`, {
          clip: { x, y, width: right - x, height: bottom - y },
        })
        menuShot = files.some((f) => f.name === `pista-menu-${sfx}.png`)
      }
      const menuRows = await page
        .getByTestId('session-strip-focus-toggle')
        .locator('xpath=..')
        .locator('button')
        .allInnerTexts()
        .catch(() => [] as string[])
      await page.keyboard.press('Escape')
      await sleep(300)
      Object.assign(measures[measures.length - 1], {
        metricas: mm,
        menuPista: { open: menuOpen, shot: menuShot, rows: menuRows },
      })
    }

    // Estados de interação do Pista, largura cheia, na Home.
    await setWin(1600, 1000)
    await goArea('overview')
    await ensurePista(true)
    await sleep(600)
    const db = await boxOf(dock)
    const dockClip = {
      x: Math.max(0, db.x - 12),
      y: Math.max(0, db.y - 120),
      width: db.width + 24,
      height: db.height + 132,
    }
    // Hover num card inteiro na faixa (o que desceu de linha é inerte).
    const hoverTarget = firstPlainCard()
    if (await hoverTarget.count()) {
      await hoverTarget.hover({ timeout: ACT })
      await sleep(500)
      await shot(`pista-${T.name}-cheia-hover.png`, { clip: dockClip })
    } else notes.push(`pista-${T.name}: nenhum card inteiro para o hover`)
    await page.mouse.move(5, 300)
    await blur()
    await sleep(300)
    await page.keyboard.press('Control+j')
    await sleep(500)
    let fv = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null
      return {
        card: !!a?.hasAttribute('data-pista-card-main'),
        focusVisible: !!a?.matches(':focus-visible'),
        text: (a?.textContent ?? '').trim().slice(0, 20),
      }
    })
    if (!fv.focusVisible) {
      // Ctrl+J pousa o foco por focus(); se o anel não aparecer, Tab para o próximo card.
      await page.keyboard.press('Tab')
      await sleep(300)
      fv = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null
        return {
          card: !!a?.hasAttribute('data-pista-card-main'),
          focusVisible: !!a?.matches(':focus-visible'),
          text: (a?.textContent ?? '').trim().slice(0, 20),
        }
      })
    }
    notes.push(`foco de teclado ${T.name}: ${JSON.stringify(fv)}`)
    await shot(`pista-${T.name}-cheia-foco-teclado.png`, { clip: dockClip })
    await blur()
    await transition(`pista-${T.name}-cheia-transicao`)
    if (process.env.DR_GALLERY) await galleryShots(T.name)
  }
  await closeOverlays(page).catch(() => {})
} catch (e) {
  const err = e as Error
  if (process.env.DR_DIAG) {
    await page.screenshot({ path: process.env.DR_DIAG, timeout: 8000 }).catch(() => {})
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
  for (const W of WIDTHS) {
    const sfx = `${T.name}-${W.tag}`
    expected.push(
      `projetos-${sfx}-pista-recolhido.png`,
      `toolbar-${sfx}-projetos.png`,
      `home-${sfx}-pista-expandido.png`,
      `toolbar-${sfx}-home.png`,
      `home-inteira-${sfx}.png`,
      `sidebar-${sfx}-expandida.png`,
      `sidebar-${sfx}-recolhida.png`,
      `metricas-${sfx}.png`,
      `metricas-${sfx}-modelos.png`,
      `pista-menu-${sfx}.png`,
    )
  }
  const tr = `pista-${T.name}-cheia-transicao`
  expected.push(
    `pista-${T.name}-cheia-hover.png`,
    `pista-${T.name}-cheia-foco-teclado.png`,
    `${tr}-1-antes.png`,
    `${tr}-3-fim.png`,
    `${tr}.gif`,
  )
}
const missing = expected.filter((n) => !names.has(n))
const missingMid = THEMES.filter(
  (T) => ![...names].some((n) => n.startsWith(`pista-${T.name}-cheia-transicao-2-meio-`)),
).map((T) => `pista-${T.name}-cheia-transicao-2-meio-*.png`)
check('rodada', exitCode === 0 ? 'PASS' : 'FAIL', { exitCode, temas: THEMES.map((t) => t.id) })
check('capturas-completas', missing.length + missingMid.length === 0 ? 'PASS' : 'FAIL', {
  esperadas: expected.length + THEMES.length,
  geradas: files.length,
  faltando: [...missing, ...missingMid].slice(0, 20),
})
const M = measures as any[]
const byKind = (f: (m: any) => boolean) => M.filter((m) => !f(m)).map((m) => m.at)
const metBad = byKind((m) => m.metricas && !m.metricas.error && m.metricas.layoutOk)
check('metricas-modelos', M.length > 0 && metBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: metBad,
  porLargura: M.map(
    (m) =>
      `${m.at}: ${m.metricas?.error ?? `${m.metricas?.rows} modelos, ${m.metricas?.wide ? 'ao lado' : 'empilhado'} ok=${m.metricas?.layoutOk}`}`,
  ),
})
const menuBad = byKind((m) => m.menuPista?.open && m.menuPista?.shot)
check('menu-pista-aberto', M.length > 0 && menuBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: menuBad,
  linhas: M[0]?.menuPista?.rows ?? null,
})
const rectBad = M.flatMap((m) =>
  [
    ['projetos', m.tbRectsProj],
    ['home', m.tbRectsHome],
  ]
    .filter(([, r]: any) => !r || r.error || r.overlaps?.length || r.outside?.length)
    .map(([where, r]: any) => ({
      at: `${m.at}-${where}`,
      erro: r?.error,
      sobre: r?.overlaps,
      fora: r?.outside,
    })),
)
check('toolbar-retangulos', M.length > 0 && rectBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: rectBad.slice(0, 6),
})
// A Home semeada tem várias sessões. A 900 px ainda devem caber dois cards
// completos, com as ações e o contador de sessões fora da faixa.
const homeBad = byKind(
  ({ pistaHome }) =>
    pistaHome?.expanded === 'true' &&
    pistaHome.shown?.length >= 2 &&
    pistaHome.shownOutside?.length === 0 &&
    pistaHome.moreOk,
)
check('pista-home-expandida', M.length > 0 && homeBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: homeBad,
  porLargura: M.map(({ at, pistaHome }) => ({
    at, largura: pistaHome?.trackW, visiveis: pistaHome?.shown, restantes: pistaHome?.more?.text,
  })),
})
const pistaBad = byKind(
  (m) =>
    m.pistaProj &&
    !m.pistaProj.error &&
    m.pistaProj.shownOutside?.length === 0 &&
    m.pistaProj.moreOk,
)
check('pista-so-cards-inteiros', M.length > 0 && pistaBad.length === 0 ? 'PASS' : 'FAIL', {
  problemas: pistaBad,
  porLargura: M.map(
    (m) =>
      `${m.at}: fora=${JSON.stringify(m.pistaProj?.hidden)} +N=${m.pistaProj?.more?.text ?? '-'}`,
  ),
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
  join(OUT, 'index.json'),
  JSON.stringify({ summary, checks, files, notes, consoleErrors, measures }, null, 2),
)
rmSync(SANDBOX, { recursive: true, force: true })
for (const n of notes) say(`nota ${n}`)
say(`erros de console: ${consoleErrors.length} ${JSON.stringify(consoleErrors.slice(0, 5))}`)
say(`arquivos: ${files.length}`)
say(`RESUMO: ${summary.pass} PASS · ${summary.fail} FAIL · ${summary.na} N-A`)
for (const [k, v] of rows) say(`  ${v.status.padEnd(4)} ${k}`)
say(`índice: ${join(OUT, 'index.json')}`)
process.exit(exitCode)
