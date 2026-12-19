// Capturas para a revisão de design da Wave 2, trilha Sessão (PR #385): o
// SessionHeader como faixa de telemetria, o segmented Chat/Terminal, a aba do
// dock com o badge Codex, o ponto de "Aguardando você" e a seleção do xterm,
// nos temas Vácuo (escuro) e Claro.
//
// Por tema, Fase A, uma pane ("demo-espera", aguardando você, Opus 5.5 com contexto):
//   hero na janela de 1600 px; segmented em repouso, hover, foco de teclado e
//   press; no Claro, a seleção do xterm.
// Fase B, split com a "demo-codex" à direita:
//   2600 px (emulado): as duas no hero; 2000 px (emulado): linha com modelo e
//   tempo; 1600 px: linha compacta; 900 px: painel estreito; Pista expandido
//   com o card Codex; recorte das abas.
//
// Perfil LIMPO, como o wave2-design-review: um boot de bootstrap cria o app.db
// num userData vazio; depois só dados fictícios (projeto "Demo", repos
// descartáveis no tmpdir) e stubs do claude e do codex num HOME fake. Nenhuma
// cópia do perfil real.
//
// Rodar (com out/ buildado e nativos na ABI do Electron), sem pipe na saída:
//   npx tsx e2e/scenarios/wave2-session-review.ts > <log> 2>&1
// DR_THEMES=paper limita os temas; DR_OUT muda a pasta das capturas.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Locator } from 'playwright'
import { cleanCopy, closeOverlays } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { REPO_ROOT, launchApp, writeCopyPrefs } from '../driver/launch'
import { writeRoomClaudeStub } from '../driver/room-stub'
import { CHILD_HIBERNATE_AFTER_MIN_PREF, HIBERNATE_AFTER_MIN_PREF } from '../../shared/hibernate'

const RUN_ID = Date.now()
const OUT = join(
  REPO_ROOT,
  '.cm-drive',
  'screenshots',
  process.env.DR_OUT ?? 'wave2-session-review',
)
const SANDBOX = join(tmpdir(), `w2-session-${RUN_ID}`)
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
const ACT = 8000

const notes: string[] = []
const measures: Array<Record<string, unknown>> = []
const files: Array<{ name: string; w: number; h: number }> = []
const say = (m: string) => console.log(`[sr] ${m}`)
type Status = 'PASS' | 'FAIL'
const checks: Record<string, { status: Status; evidence: unknown }> = {}
const check = (k: string, ok: boolean, evidence: unknown) => {
  checks[k] = { status: ok ? 'PASS' : 'FAIL', evidence }
  say(`${ok ? 'PASS' : 'FAIL'} ${k} ${JSON.stringify(evidence).slice(0, 400)}`)
}

// ---------------- sandbox ----------------
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' })
const REPOS = ['demo-espera', 'demo-codex']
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
  'session.defaultPaneMode': JSON.stringify('terminal'),
  'handoffs.requireApproval': JSON.stringify(false),
  [HIBERNATE_AFTER_MIN_PREF]: JSON.stringify(0),
  [CHILD_HIBERNATE_AFTER_MIN_PREF]: JSON.stringify(0),
  'gpu.disabled': JSON.stringify(false),
  'gpu.disabledByUser': JSON.stringify(false),
  'sessions.mothersAndAttentionOnly': JSON.stringify(false),
  theme: JSON.stringify({ presetId: THEMES[0].id }),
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
async function shot(name: string, opts: { clip?: Clip } = {}) {
  try {
    await page.screenshot({ path: join(OUT, name), timeout: 10_000, ...opts })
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
const pad = (b: Clip, p: number, max: { w: number; h: number }): Clip => {
  const x = Math.max(0, b.x - p)
  const y = Math.max(0, b.y - p)
  return {
    x,
    y,
    width: Math.min(max.w, b.x + b.width + p) - x,
    height: Math.min(max.h, b.y + b.height + p) - y,
  }
}
const viewport = () => page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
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
    if (Math.abs((await page.evaluate(() => innerWidth)) - w) <= 4) return
    notes.push(`setSize ${w}x${h} se perdeu (tentativa ${i + 1})`)
  }
}
// Largura além da tela (2600/2000 px): emula o viewport pelo CDP, como o
// homeFull do wave2-design-review. O ResizeObserver do header reage igual.
async function withViewport(w: number, h: number, run: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: 0,
      mobile: false,
    })
    await sleep(1000)
    await run()
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
    await cdp.detach().catch(() => {})
    await sleep(700)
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
async function setTheme(id: string) {
  await page.evaluate((id) => (window as any).api.prefs.set('theme', { presetId: id }), id)
  await page.reload()
  await waitBoot()
  await requireFrames(`tema ${id}`)
  await sleep(1200)
  const scheme = await page.evaluate(() => document.documentElement.dataset.scheme ?? null)
  notes.push(`tema ${id}: scheme=${scheme}`)
}
const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
const headers = () => page.locator('[data-testid="session-header"]:visible')
// Pelo nome; a pane estreita (tier narrow) não mostra o nome, então cai na
// posição: a "demo-espera" à esquerda e a "demo-codex" à direita.
async function headerOf(label: string): Promise<Locator> {
  const byText = headers().filter({ hasText: label })
  if (await byText.count()) return byText.first()
  const n = await headers().count()
  const xs: Array<{ i: number; x: number }> = []
  for (let i = 0; i < n; i++) xs.push({ i, x: (await headers().nth(i).boundingBox())?.x ?? 0 })
  xs.sort((a, b) => a.x - b.x)
  const pick = label === 'demo-codex' ? xs[xs.length - 1] : xs[0]
  return headers().nth(pick?.i ?? 0)
}
const dock = page.getByTestId('pista-dock')
async function ensurePista(want: boolean) {
  if (!(await dock.count())) return
  if (((await dock.getAttribute('data-expanded')) === 'true') !== want) {
    await page.getByTestId('pista-toggle').click({ timeout: ACT })
    await sleep(600)
  }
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
// Transcript no formato que o session-activity lê: message.model vira o modelo
// e usage (input + cache_read) vira o contexto.
function transcript(cc: string, model: string, context: number) {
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
        message: { role: 'user', content: 'roda a suíte de pagamentos' },
      },
      {
        type: 'assistant',
        uuid: 'a0',
        sessionId: cc,
        timestamp: ts,
        message: {
          id: 'm0',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: 'Rodando a suíte de testes do módulo de pagamentos…' }],
          usage: {
            input_tokens: 8000,
            cache_read_input_tokens: context - 8000,
            output_tokens: 900,
          },
        },
      },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n',
  )
}

// O que a revisão de design precisa ler de cada header, além da captura.
async function measureHeader(at: string, label: string) {
  const h = await headerOf(label)
  if (!(await h.count())) {
    measures.push({ at, label, error: 'header não visível' })
    return
  }
  const m = await h.evaluate((el) => {
    const status = el.querySelector('[role="status"]')
    const dot = status?.querySelector(':scope > span') as HTMLElement | null
    const tel = el.querySelector('[data-testid="header-telemetry"]')
    return {
      layout: el.getAttribute('data-layout'),
      width: Math.round(el.getBoundingClientRect().width),
      height: Math.round(el.getBoundingClientRect().height),
      status: status?.getAttribute('aria-label') ?? null,
      dotBg: dot ? getComputedStyle(dot).backgroundColor : null,
      telemetry: tel ? (tel as HTMLElement).innerText.replace(/\s+/g, ' ').trim() : null,
      segmented:
        el.querySelector('[data-testid="mode-segmented"]')?.getAttribute('data-mode') ?? null,
      chatDisabled: !!el.querySelector('[data-testid="chat-toggle-disabled"]'),
      uppercase: [...el.querySelectorAll('*')].some(
        (n) => getComputedStyle(n).textTransform === 'uppercase',
      ),
    }
  })
  measures.push({ at, label, ...m })
  say(`medida ${at} ${label}: ${JSON.stringify(m)}`)
}
async function headerShot(name: string, label: string) {
  const vp = await viewport()
  const h = await headerOf(label)
  if (!(await h.count())) {
    notes.push(`${name}: header de ${label} não visível`)
    return
  }
  await shot(name, { clip: pad(await boxOf(h), 8, vp) })
}
// Header pronto para a captura: telemetria com contexto e modelo, e o ponto em
// "Aguardando você". Depois de um reload a atividade chega alguns segundos depois.
async function waitHeaderReady(label: string) {
  return waitFor(
    `header pronto ${label}`,
    async () => {
      const h = await headerOf(label)
      const tel = await h.locator('[data-testid="header-telemetry"]').innerText({ timeout: 1000 })
      const st = await h.locator('[role="status"]').getAttribute('aria-label', { timeout: 1000 })
      return /Contexto/.test(tel) && /Opus/.test(tel) && /Aguardando/.test(st ?? '')
    },
    25_000,
  )
}

// Segmented: repouso, hover e press no segmento de destino, e foco de teclado.
async function segmentedShots(prefix: string, label: string) {
  const vp = await viewport()
  const seg = (await headerOf(label)).getByTestId('mode-segmented')
  if (!(await seg.count())) {
    notes.push(`${prefix}: sem segmented em ${label}`)
    return
  }
  const clip = pad(await boxOf(seg), 16, vp)
  const target = seg.getByRole('button', { name: 'Mudar para Chat' })
  await page.mouse.move(5, vp.h / 2)
  await blur()
  await sleep(300)
  await shot(`${prefix}-repouso.png`, { clip })
  await target.hover({ timeout: ACT })
  await sleep(400)
  await shot(`${prefix}-hover.png`, { clip })
  const tb = await boxOf(target)
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2)
  await page.mouse.down()
  await sleep(150)
  await shot(`${prefix}-press.png`, { clip })
  // Solta fora do botão: o press não vira clique (a pane continua no Terminal).
  await page.mouse.move(5, vp.h / 2)
  await page.mouse.up()
  await sleep(300)
  await target.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await sleep(300)
  const fv = await target.evaluate((el) => el.matches(':focus-visible')).catch(() => false)
  notes.push(`${prefix}: foco de teclado no segmento de destino, :focus-visible=${fv}`)
  await shot(`${prefix}-foco.png`, { clip })
  await blur()
  const mode = await seg.getAttribute('data-mode')
  if (mode !== 'terminal') notes.push(`${prefix}: o press mudou o modo para ${mode}`)
}

// Seleção real no xterm: pega a instância pelos fibers do host (como o
// readXtermBuffer) e seleciona as linhas do aviso de login até o Bash(...).
async function xtermSelection(name: string, sessionId: string) {
  const vp = await viewport()
  const sel = await page.evaluate((sid) => {
    const el = [...document.querySelectorAll('.xterm')].find(
      (x) => x.closest('[data-session-id]')?.getAttribute('data-session-id') === sid,
    )
    const host = el?.parentElement as unknown as Record<string, any> | null
    const key = host ? Object.keys(host).find((k) => k.startsWith('__reactFiber$')) : undefined
    let term: any = null
    for (let f = host && key ? host[key] : null; f && !term; f = f.return) {
      for (let h = f.memoizedState; h && typeof h === 'object' && 'next' in h && !term; h = h.next) {
        const c = h.memoizedState?.current
        if (c && typeof c.loadAddon === 'function' && c.buffer?.active) term = c
      }
    }
    if (!term) return { ok: false, why: 'sem instância' }
    const buf = term.buffer.active
    const top = buf.viewportY
    let from = -1
    let to = -1
    for (let y = top; y < top + term.rows; y++) {
      const t = buf.getLine(y)?.translateToString(true) ?? ''
      if (from < 0 && /login expires/.test(t)) from = y
      if (/Bash\(touch/.test(t)) to = y
    }
    if (from < 0 || to < from) return { ok: false, why: `linhas não achadas (${from}, ${to})` }
    term.selectLines(from, to)
    return { ok: term.hasSelection(), text: term.getSelection().slice(0, 80) }
  }, sessionId)
  notes.push(`${name}: ${JSON.stringify(sel)}`)
  await sleep(400)
  const screen = page.locator(`[data-session-id="${sessionId}"] .xterm-screen`).first()
  if (!(await screen.count())) return
  const b = await boxOf(screen)
  await shot(name, {
    clip: pad(
      { x: b.x, y: b.y, width: Math.min(820, b.width), height: Math.min(300, b.height) },
      8,
      vp,
    ),
  })
}

// Panes abertas pela via do usuário: minimizar fecha a aba (a sessão segue viva)
// e o card do Pista reabre. Sem pane ativa abre sozinha; com ativa, split à direita.
async function closeAllPanes() {
  for (let i = 0; i < 4; i++) {
    const h = headers().first()
    if (!(await h.count())) return
    await h.getByRole('button', { name: 'Minimizar', exact: true }).click({ timeout: ACT })
    await sleep(600)
  }
}
async function openFromPista(label: string) {
  await ensurePista(false)
  await dock
    .locator(`[data-pista-card-main][aria-label^="${label} · "]`)
    .first()
    .click({ timeout: ACT })
  await sleep(1500)
}

async function phaseA(T: (typeof THEMES)[number], esperaId: string) {
  await setWin(1600, 1000)
  await sleep(800)
  await waitHeaderReady('demo-espera')
  const at = `${T.name}-pane-unica-1600`
  await measureHeader(at, 'demo-espera')
  await shot(`sessao-${at}.png`)
  await headerShot(`header-${at}.png`, 'demo-espera')
  await segmentedShots(`segmented-${T.name}-hero`, 'demo-espera')
  if (T.id === 'paper') await xtermSelection('xterm-claro-selecao.png', esperaId)
  await setWin(900, 1000)
  await sleep(900)
  await measureHeader(`${T.name}-pane-unica-900`, 'demo-espera')
  await shot(`sessao-${T.name}-pane-unica-900.png`)
  await headerShot(`header-${T.name}-pane-unica-900.png`, 'demo-espera')
  await setWin(1600, 1000)
  await sleep(600)
}

async function phaseB(T: (typeof THEMES)[number]) {
  notes.push(`${T.name}: headers visíveis no split: ${await headers().count()}`)
  const widths: Array<{ tag: string; w: number; emulate: boolean }> = [
    { tag: '2600', w: 2600, emulate: true },
    { tag: '2000', w: 2000, emulate: true },
    { tag: '1600', w: 1600, emulate: false },
    { tag: '900', w: 900, emulate: false },
  ]
  for (const W of widths) {
    const at = `${T.name}-split-${W.tag}`
    const run = async () => {
      await measureHeader(at, 'demo-espera')
      await measureHeader(at, 'demo-codex')
      await shot(`sessao-${at}.png`)
      await headerShot(`header-${at}-espera.png`, 'demo-espera')
      await headerShot(`header-${at}-codex.png`, 'demo-codex')
    }
    if (W.emulate) {
      await setWin(1600, 1000)
      await withViewport(W.w, 1000, run)
    } else {
      await setWin(W.w, 1000)
      await sleep(900)
      await run()
    }
  }
  await setWin(1600, 1000)
  await sleep(600)
  const vp = await viewport()
  const tab = page.locator('.dv-tab:visible', { hasText: 'demo-codex' }).first()
  if (await tab.count())
    await shot(`abas-${T.name}-codex.png`, { clip: pad(await boxOf(tab), 24, vp) })
  else notes.push(`abas-${T.name}: sem aba demo-codex visível`)
  await ensurePista(true)
  await sleep(800)
  if (await dock.count()) {
    const db = await boxOf(dock)
    await shot(`pista-${T.name}-codex.png`, {
      clip: pad({ x: db.x, y: db.y, width: db.width, height: db.height }, 12, vp),
    })
  } else notes.push(`pista-${T.name}: sem dock`)
  await ensurePista(false)
}

let exitCode = 0
try {
  await setWin(1600, 1000)
  await waitBoot()
  await requireFrames('boot')

  const espera = await spawn('demo-espera')
  await waitFor('stub espera', async () => stubPid(espera.ccSessionId ?? '') !== null)
  transcript(espera.ccSessionId!, 'claude-opus-5-5', 120_000)
  await page.evaluate((id) => (window as any).api.sessions.write(id, 'PEDE-PERMISSAO\r'), espera.id)
  await waitFor(
    'espera waiting',
    async () => (await live()).find((r) => r.id === espera.id)?.status === 'waiting',
  )
  await closeOverlays(page).catch(() => {})
  await goArea('projects')
  await ensurePista(false)

  // Cada tema monta o próprio split depois do reload do tema: o restore do
  // dockview perde o split no reload (task 94007046), fora do escopo daqui.
  for (const [i, T] of THEMES.entries()) {
    if (i > 0) {
      await setTheme(T.id)
      await goArea('projects')
      await ensurePista(false)
      await closeAllPanes()
      await openFromPista('demo-espera')
    }
    await phaseA(T, espera.id)
    if (i === 0) {
      await spawn('demo-codex', 'codex')
      await closeOverlays(page).catch(() => {})
      await goArea('projects')
      await ensurePista(false)
    } else await openFromPista('demo-codex')
    await sleep(1000)
    await phaseB(T)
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
for (const T of THEMES) {
  expected.push(
    `sessao-${T.name}-pane-unica-1600.png`,
    `header-${T.name}-pane-unica-1600.png`,
    `sessao-${T.name}-pane-unica-900.png`,
    `header-${T.name}-pane-unica-900.png`,
    ...['repouso', 'hover', 'press', 'foco'].map((s) => `segmented-${T.name}-hero-${s}.png`),
    ...['2600', '2000', '1600', '900'].flatMap((w) => [
      `sessao-${T.name}-split-${w}.png`,
      `header-${T.name}-split-${w}-espera.png`,
      `header-${T.name}-split-${w}-codex.png`,
    ]),
    `abas-${T.name}-codex.png`,
    `pista-${T.name}-codex.png`,
  )
  if (T.id === 'paper') expected.push('xterm-claro-selecao.png')
}
const missing = expected.filter((n) => !names.has(n))
check('rodada', exitCode === 0, { exitCode, temas: THEMES.map((t) => t.id) })
check('capturas-completas', missing.length === 0, {
  esperadas: expected.length,
  geradas: files.length,
  faltando: missing.slice(0, 20),
})
const M = measures as Array<Record<string, any>>
const find = (at: string, label: string) => M.find((m) => m.at === at && m.label === label)
const layoutBad = THEMES.flatMap((T) =>
  [
    [`${T.name}-pane-unica-1600`, 'demo-espera', 'hero'],
    [`${T.name}-pane-unica-900`, 'demo-espera', 'strip'],
    [`${T.name}-split-2600`, 'demo-espera', 'hero'],
    [`${T.name}-split-2000`, 'demo-espera', 'strip'],
  ]
    .filter(([at, label, want]) => find(at, label)?.layout !== want)
    .map(([at, label, want]) => `${at}/${label}: ${find(at, label)?.layout} ≠ ${want}`),
)
check('layouts-por-largura', layoutBad.length === 0, { problemas: layoutBad })
const heroBad = THEMES.map((T) => find(`${T.name}-pane-unica-1600`, 'demo-espera')).filter(
  (m) => !m || !/Aguardando/.test(m.status ?? '') || !/Opus/.test(m.telemetry ?? ''),
)
check('hero-em-espera-com-telemetria', heroBad.length === 0, {
  porTema: THEMES.map((T) => {
    const m = find(`${T.name}-pane-unica-1600`, 'demo-espera')
    return `${T.name}: ${m?.status} · ${m?.telemetry} · ponto ${m?.dotBg}`
  }),
})
check('sem-caixa-alta-no-header', M.length > 0 && !M.some((m) => m.uppercase), {
  comCaixaAlta: M.filter((m) => m.uppercase).map((m) => `${m.at}/${m.label}`),
})
check(
  'codex-sem-chat',
  M.filter((m) => m.label === 'demo-codex' && !m.error).every((m) => !m.segmented),
  {
    codex: M.filter((m) => m.label === 'demo-codex').map(
      (m) => `${m.at}: seg=${m.segmented} off=${m.chatDisabled}`,
    ),
  },
)
const consoleOthers = consoleErrors.filter((t) => !/dockview: failed to deserialize layout/.test(t))
check('console', consoleOthers.length === 0, {
  total: consoleErrors.length,
  outros: consoleOthers.slice(0, 10),
})
const rows = Object.entries(checks)
const summary = {
  pass: rows.filter(([, v]) => v.status === 'PASS').length,
  fail: rows.filter(([, v]) => v.status === 'FAIL').length,
  falhas: rows.filter(([, v]) => v.status === 'FAIL').map(([k]) => k),
}
writeFileSync(
  join(OUT, 'index.json'),
  JSON.stringify({ summary, checks, files, notes, consoleErrors, measures }, null, 2),
)
rmSync(SANDBOX, { recursive: true, force: true })
for (const n of notes) say(`nota ${n}`)
say(`arquivos: ${files.length}`)
say(`RESUMO: ${summary.pass} PASS · ${summary.fail} FAIL`)
for (const [k, v] of rows) say(`  ${v.status.padEnd(4)} ${k}`)
say(`índice: ${join(OUT, 'index.json')}`)
process.exit(exitCode)
