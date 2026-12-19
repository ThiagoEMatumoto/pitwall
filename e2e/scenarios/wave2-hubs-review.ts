// Capturas para a revisão de design dos hubs do Design Studio e de Diagramas
// (PR #386: cards com tokens, hover que sobe, press que afunda, anel de foco por
// Tab, miniatura de diagrama sobre fundo escuro fixo). Nos 5 temas de
// src/lib/themes.ts, na largura cheia, com a seção "Recentes" ativa: o hub com o
// Pista recolhido (<hub>-hub_<tema>_cheia.png) e com o Pista aberto
// (…_pista-aberta.png), medindo por bounding rects e elementFromPoint se o Pista
// cobre o header ou a grade (pista-cobertura.json). No Vácuo e no Claro, na
// largura cheia: hover, press, foco de teclado (card e linha da sidebar) e pasta
// selecionada; e uma captura por hub a 900 px (<hub>-hub_<tema>_900.png) por
// emulação de viewport no CDP, porque o setContentSize se perde nessa largura.
// DR_THEMES=slate,paper limita a rodada.
//
// Perfil LIMPO, como em wave2-design-review.ts: um boot de bootstrap cria o
// app.db num userData vazio; depois o cenário semeia só dados fictícios (pastas,
// designs e diagramas pelo MCP do próprio app, 3 sessões stub para o Pista ter
// cards) com o claude e o codex trocados por stubs num HOME fake.
//
// Três PNGs vêm do editor real (fundo opaco). Dois outros diagramas recebem
// fixtures do formato antigo (traços claros sobre transparência) via IPC.
// Rodar (com out/ buildado e nativos na ABI do Electron), sem pipe na saída:
//   DR_OUT=wave2-hubs-review npx tsx e2e/scenarios/wave2-hubs-review.ts > <log> 2>&1
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Locator } from 'playwright'
import {
  cleanCopy,
  closeOverlays,
  liveGlobal,
  spawnSession,
  waitFor as waitUntil,
} from '../driver/crew-seed'
import { editorThumbnailVisible } from '../driver/hub-thumbnail'
import { createFakeHome } from '../driver/fake-home'
import { REPO_ROOT, launchApp, writeCopyPrefs } from '../driver/launch'
import { connectMcp } from '../driver/mcp'
import { writeRoomClaudeStub } from '../driver/room-stub'
import { CHILD_HIBERNATE_AFTER_MIN_PREF, HIBERNATE_AFTER_MIN_PREF } from '../../shared/hibernate'

const RUN_ID = Date.now()
const OUT = join(REPO_ROOT, '.cm-drive', 'screenshots', process.env.DR_OUT ?? 'wave2-hubs-review')
const SANDBOX = join(tmpdir(), `w2-hubs-${RUN_ID}`)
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
// A largura cheia vem da janela. A 900 px o setContentSize se perde (gotcha do
// drive-app): o estreito sai por emulação de viewport no CDP (withViewport).
const FULL = { tag: 'cheia', w: 1600, h: 1000 } as const
const NARROW = { tag: '900', w: 900, h: 1000 } as const
// Interações e o estreito só no tema mais escuro e no único claro.
const INTERACTION_THEMES: readonly string[] = ['slate', 'paper']
const INTERACTION_STATES = ['hover', 'press', 'foco-card', 'foco-sidebar', 'pasta-ativa'] as const
const ACT = 8000

// empty = título do estado vazio de "Recentes" (HubGrid / DiagramsHubGrid): sem
// itens na seção não há <ul> da grade.
type Hub = { key: 'design' | 'diagrams'; nav: string; grid: string; card: string; empty: string }
const HUBS: readonly Hub[] = [
  {
    key: 'design',
    nav: 'Seções de designs',
    grid: 'Designs',
    card: 'doc-card',
    empty: 'Seu primeiro design começa aqui',
  },
  {
    key: 'diagrams',
    nav: 'Seções de diagramas',
    grid: 'Diagramas',
    card: 'diagram-card',
    empty: 'Nenhum diagrama ainda',
  },
]

// ---------------- dados fictícios ----------------
// Cores de pasta são escolha do usuário (chaves de tema). O seed usa info, a
// única chave cheia que não coincide com o accent de nenhum dos 5 temas, e uma
// pasta sem cor (anel vazado). warning/danger numa pasta pareceriam erro.
type SeedFolder = { name: string; color?: string }
const DESIGN_FOLDERS: SeedFolder[] = [
  { name: 'Cliente Aurora', color: 'info' },
  { name: 'Site institucional' },
]
const artboardHtml = (title: string, sub: string, bg: string, fg: string, accent: string) =>
  `<div style="display:flex;flex-direction:column;justify-content:center;gap:24px;width:100%;height:100%;padding:72px;box-sizing:border-box;background:${bg};color:${fg};font-family:sans-serif">` +
  `<h1 style="margin:0;font-size:64px;line-height:1.05">${title}</h1>` +
  `<p style="margin:0;font-size:24px;opacity:0.8">${sub}</p>` +
  `<div style="width:220px;height:56px;border-radius:12px;background:${accent}"></div></div>`
const DESIGN_DOCS: Array<{
  title: string
  folder: string | null
  archived?: boolean
  html: string
}> = [
  {
    title: 'Aurora · Landing',
    folder: 'Cliente Aurora',
    html: artboardHtml(
      'Energia solar no seu bairro',
      'Simule a economia em 2 minutos',
      '#0f3d5e',
      '#ffffff',
      '#ffd166',
    ),
  },
  {
    title: 'Aurora · Checkout',
    folder: 'Cliente Aurora',
    html: artboardHtml(
      'Revise o seu plano',
      'Plano Casa · 12 painéis',
      '#f6f7f9',
      '#1b1f24',
      '#2f80ed',
    ),
  },
  {
    title: 'Institucional · Home',
    folder: 'Site institucional',
    html: artboardHtml(
      'Construímos pontes',
      'Engenharia desde 1998',
      '#2b2d42',
      '#edf2f4',
      '#ef233c',
    ),
  },
  {
    title: 'Institucional · Equipe',
    folder: 'Site institucional',
    html: artboardHtml('Quem faz', '42 pessoas em 3 cidades', '#fefae0', '#283618', '#bc6c25'),
  },
  {
    title: 'Rascunho de onboarding',
    folder: null,
    html: artboardHtml('Boas-vindas', 'Passo 1 de 3', '#1a1a2e', '#e0e0ff', '#7b61ff'),
  },
  {
    title: 'Campanha de inverno (antiga)',
    folder: null,
    archived: true,
    html: artboardHtml('Inverno 2025', 'Até 30% off', '#e3f2fd', '#0d47a1', '#1976d2'),
  },
]
const DIAGRAM_FOLDERS: SeedFolder[] = [
  { name: 'Plataforma', color: 'info' },
  { name: 'Fluxos de cadastro' },
]
// Fluxo linear com um losango de decisão no meio (skeleton do diagram_create).
const flow = (steps: string[], decision: string, no: string) => {
  const nodes = [
    { id: 'n0', type: 'ellipse', label: { text: steps[0] } },
    ...steps.slice(1).map((s, i) => ({ id: `n${i + 1}`, type: 'rectangle', label: { text: s } })),
    { id: 'dec', type: 'diamond', label: { text: decision } },
    { id: 'no', type: 'rectangle', label: { text: no } },
  ]
  const last = `n${steps.length - 1}`
  const arrows = [
    ...steps.slice(1).map((_, i) => ({
      id: `a${i}`,
      type: 'arrow',
      start: { id: `n${i}` },
      end: { id: `n${i + 1}` },
    })),
    { id: 'ad', type: 'arrow', start: { id: last }, end: { id: 'dec' } },
    { id: 'an', type: 'arrow', start: { id: 'dec' }, end: { id: 'no' }, label: { text: 'não' } },
  ]
  return [...nodes, ...arrows]
}
const DIAGRAMS: Array<{
  title: string
  folder: string | null
  editorThumb: boolean
  args: Record<string, unknown>
}> = [
  {
    title: 'Arquitetura da plataforma',
    folder: 'Plataforma',
    editorThumb: true,
    args: { template: 'software-architecture' },
  },
  {
    title: 'Microsserviços de pagamento',
    folder: 'Plataforma',
    editorThumb: false,
    args: { template: 'microservices' },
  },
  {
    title: 'Cadastro de cliente',
    folder: 'Fluxos de cadastro',
    editorThumb: true,
    args: {
      kind: 'flow',
      elements: flow(
        ['Início', 'Formulário', 'Valida CPF', 'Cria conta'],
        'E-mail ok?',
        'Reenvia código',
      ),
    },
  },
  {
    title: 'Recuperação de senha',
    folder: 'Fluxos de cadastro',
    editorThumb: false,
    args: {
      kind: 'flow',
      elements: flow(
        ['Esqueci a senha', 'Envia link', 'Nova senha'],
        'Link válido?',
        'Pede outro link',
      ),
    },
  },
  {
    title: 'Pipeline de recomendação',
    folder: null,
    editorThumb: true,
    args: { template: 'ml-pipeline' },
  },
  {
    title: 'Modelo de pedidos',
    folder: null,
    editorThumb: false,
    args: {
      kind: 'er',
      elements: [
        {
          id: 'cliente',
          type: 'entity',
          name: 'cliente',
          fields: [
            { name: 'id', type: 'uuid', pk: true },
            { name: 'nome', type: 'text' },
          ],
        },
        {
          id: 'pedido',
          type: 'entity',
          name: 'pedido',
          fields: [
            { name: 'id', type: 'uuid', pk: true },
            { name: 'cliente_id', type: 'uuid', fk: true },
            { name: 'total', type: 'numeric' },
          ],
        },
        {
          id: 'item',
          type: 'entity',
          name: 'item_pedido',
          fields: [
            { name: 'pedido_id', type: 'uuid', fk: true },
            { name: 'sku', type: 'text' },
          ],
        },
        {
          id: 'r1',
          type: 'arrow',
          start: { id: 'cliente' },
          end: { id: 'pedido' },
          relation: '1:N',
        },
        { id: 'r2', type: 'arrow', start: { id: 'pedido' }, end: { id: 'item' }, relation: '1:N' },
      ],
    },
  },
]

const notes: string[] = []
const files: Array<{ name: string; w: number; h: number }> = []
const pistaMeasures: Array<Record<string, unknown>> = []
const interactionLog: Array<{ at: string; state: string; ok: boolean; evidence: unknown }> = []
const legacyThumbs: Array<{ title: string; theme: string; ok: boolean }> = []
const editorThumbs: Array<{ title: string; id: string; written: boolean; probe: unknown }> = []
const narrowControls: Array<{ hub: string; tema: string; issues: string[] }> = []
const narrowMeasures: Array<{ hub: string; tema: string; w: number; h: number }> = []
const seeded = { designs: 0, diagramas: 0 }
const say = (m: string) => console.log(`[hubs] ${m}`)
type Status = 'PASS' | 'FAIL' | 'N-A'
const checks: Record<string, { status: Status; evidence: unknown }> = {}
const check = (k: string, status: Status, evidence: unknown) => {
  checks[k] = { status, evidence }
  say(`${status} ${k} ${JSON.stringify(evidence).slice(0, 400)}`)
}

// ---------------- sandbox ----------------
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' })
const REPOS = ['demo-api', 'demo-web', 'demo-docs']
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
  if (root.startsWith(SANDBOX))
    await boot.page
      .getByRole('button', { name: 'Entrar no box', exact: true })
      .click({ timeout: 10_000 })
      .catch((e) => notes.push(`Entrar no box: ${(e as Error).message.split('\n')[0]}`))
  else notes.push(`pasta-raiz fora do sandbox (${root}): não entrei no box`)
  await boot.page
    .getByTestId('rail-projects')
    .waitFor({ state: 'visible', timeout: 45_000 })
    .catch((e) => notes.push(`bootstrap sem rail: ${(e as Error).message.split('\n')[0]}`))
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
  if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300))
})
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 300)}`))

const sleep = (ms: number) => page.waitForTimeout(ms)
const shim = () => page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)')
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
async function padClip(b: Clip, pad: number): Promise<Clip> {
  const vw = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
  const x = Math.max(0, Math.floor(b.x - pad))
  const y = Math.max(0, Math.floor(b.y - pad))
  return {
    x,
    y,
    width: Math.min(vw.w, Math.ceil(b.x + b.width + pad)) - x,
    height: Math.min(vw.h, Math.ceil(b.y + b.height + pad)) - y,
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
// Estreito: emula o viewport pelo CDP, como o wave2-session-review. O
// ResizeObserver do header reage igual a uma janela de 900 px.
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
async function goArea(id: string) {
  await page.getByTestId(`rail-${id}`).click({ timeout: ACT })
  await sleep(700)
  if ((await frames(500)) === 0) await requireFrames(`área ${id}`)
}
// Hover e press são motion-safe/motion-reduce: com "reduzir movimento" no SO o
// card não sobe nem afunda e as capturas não mostrariam o estado. O valor nativo
// fica nas notas; a emulação é reaplicada a cada reload.
let nativeReducedMotion: boolean | null = null
async function waitBoot() {
  await page.getByTestId('rail-projects').waitFor({ state: 'visible', timeout: 30_000 })
  await page
    .locator('.spl-skip')
    .click({ timeout: 2500 })
    .catch(() => {})
  await shim()
  if (nativeReducedMotion === null)
    nativeReducedMotion = await page.evaluate(
      () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    )
  await page
    .emulateMedia({ reducedMotion: 'no-preference' })
    .catch((e) => notes.push(`emulateMedia: ${(e as Error).message.split('\n')[0]}`))
}
const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
const dock = page.getByTestId('pista-dock')
async function ensurePista(want: boolean) {
  if (((await dock.getAttribute('data-expanded')) === 'true') !== want) {
    await page.getByTestId('pista-toggle').click({ timeout: ACT })
    await sleep(600)
  }
}
// Duração de um token de movimento em ms ("200ms" ou "0.2s").
async function cssMs(name: string): Promise<number> {
  const raw = await page.evaluate(
    (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
    name,
  )
  const v = parseFloat(raw)
  if (!Number.isFinite(v)) return 0
  return raw.endsWith('ms') ? v : v * 1000
}

// ---------------- hubs ----------------
const hubNav = (H: Hub) => page.locator(`nav[aria-label="${H.nav}"]`)
const hubGrid = (H: Hub) => page.locator(`ul[aria-label="${H.grid}"]`)
// O <main> mais próximo da grade: o shell pode ter um <main> por fora com outro header.
const hubHeader = (H: Hub) => hubGrid(H).locator('xpath=ancestor::main[1]/header').first()
const recentRow = (H: Hub) => hubNav(H).getByRole('button', { name: /^Recentes/ })
const backToDiagrams = page.getByRole('button', { name: 'Voltar para diagramas', exact: true })

// A imagem sozinha não detecta texto cortado nem o menu de pasta oculto.
async function checkNarrowControls(H: Hub) {
  const issues = await hubHeader(H).evaluate((header) => {
    const problems: string[] = []
    const search = header.querySelector<HTMLInputElement>('input[role="searchbox"]')
    const bounds = header.getBoundingClientRect()
    for (const el of header.querySelectorAll('input,button')) {
      const r = el.getBoundingClientRect()
      if (!r.width || r.left < bounds.left - 1 || r.right > Math.min(bounds.right, innerWidth) + 1) {
        problems.push(el.getAttribute('aria-label') || el.textContent || el.tagName)
      }
    }
    if (!search) problems.push('busca ausente')
    else {
      const style = getComputedStyle(search)
      const available = search.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.font = style.font
      if (ctx.measureText(search.placeholder).width > available) problems.push('busca truncada')
    }
    return problems
  })
  const nav = hubNav(H)
  if (!(await nav.getByRole('button', { name: 'Nova pasta' }).isVisible())) issues.push('Nova pasta')
  const menu = nav.getByRole('button', { name: /^Opções da pasta/ }).first()
  if (!(await menu.isVisible())) issues.push('menu de pasta')
  else {
    await menu.hover({ timeout: ACT })
    await menu.click({ trial: true, timeout: ACT })
  }
  return issues
}

// true = a grade tem cards. Sem itens em "Recentes" (seed que falhou) o hub
// mostra o estado vazio no lugar da <ul>: a rodada registra e segue.
async function openHub(H: Hub): Promise<boolean> {
  await goArea(H.key)
  // Diagrama aberto esconde o hub (DiagramsArea mostra o editor).
  if (H.key === 'diagrams' && (await backToDiagrams.isVisible().catch(() => false))) {
    await backToDiagrams.click({ timeout: ACT })
    await sleep(600)
  }
  await hubNav(H).waitFor({ state: 'visible', timeout: 15_000 })
  await recentRow(H).click({ timeout: ACT })
  await hubGrid(H)
    .or(page.getByText(H.empty, { exact: true }))
    .first()
    .waitFor({ state: 'visible', timeout: 15_000 })
  // home-rise: os cards entram em cascata; a captura espera assentar.
  await sleep(900)
  const hasGrid = await hubGrid(H).isVisible()
  const msg = `hub ${H.key} sem itens em Recentes (estado vazio)`
  if (!hasGrid && !notes.includes(msg)) notes.push(msg)
  return hasGrid
}
type Item = { id: string; title: string; folderId: string | null; thumbnailVersion?: string | null }
async function hubItems(H: Hub): Promise<Item[]> {
  const r = (await page.evaluate(
    (k) =>
      k === 'design'
        ? (window as any).api.design.documentsList()
        : (window as any).api.diagrams.list(),
    H.key,
  )) as Item[] | { items?: Item[] }
  return Array.isArray(r) ? r : (r?.items ?? [])
}
// Card com miniatura real: no Diagramas é onde o fundo escuro fixo aparece.
async function pickCard(H: Hub): Promise<Locator> {
  const cards = page.getByTestId(H.card)
  const withThumb =
    H.key === 'diagrams'
      ? cards.filter({ has: page.locator('img') })
      : cards.filter({ hasNot: page.getByTestId('thumb-placeholder') })
  return (await withThumb.count()) ? withThumb.first() : cards.first()
}
const activeInfo = (H: Hub) =>
  page.evaluate((cardId) => {
    const a = document.activeElement as HTMLElement | null
    return {
      focusVisible: !!a?.matches(':focus-visible'),
      inCard: !!a?.closest(`[data-testid="${cardId}"]`),
      inNav: !!a?.closest('nav'),
      text: (a?.textContent ?? '').trim().slice(0, 40),
    }
  }, H.card)

// O Pista cobre o header ou a grade? Geometria (interseção dos retângulos) e o
// que está de fato por cima (elementFromPoint) nos pontos do header e no centro
// e na base de cada card visível na área de rolagem.
async function pistaCover(H: Hub) {
  await shim()
  return page.evaluate(
    ({ nav, grid, card }) => {
      type B = { left: number; top: number; right: number; bottom: number; w: number; h: number }
      const box = (el: Element | null | undefined): B | null => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        return {
          left: Math.round(r.left),
          top: Math.round(r.top),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          w: Math.round(r.width),
          h: Math.round(r.height),
        }
      }
      const inter = (a: B | null, b: B | null) =>
        !a || !b
          ? 0
          : Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
            Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      const dockEl = document.querySelector('[data-testid="pista-dock"]')
      const surface = dockEl?.querySelector('[data-pista-surface]') ?? dockEl
      const gridEl = document.querySelector(`ul[aria-label="${grid}"]`)
      const mainEl = gridEl?.closest('main') ?? null
      const header = mainEl?.querySelector(':scope > header') ?? null
      let scroller: HTMLElement | null = gridEl?.parentElement ?? null
      while (
        scroller &&
        scroller !== mainEl &&
        !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
      )
        scroller = scroller.parentElement
      const sb = box(surface)
      const hb = box(header)
      const scb = box(scroller)
      const gb = box(gridEl)
      const visGrid: B | null =
        gb && scb
          ? {
              left: Math.max(gb.left, scb.left),
              top: Math.max(gb.top, scb.top),
              right: Math.min(gb.right, scb.right),
              bottom: Math.min(gb.bottom, scb.bottom),
              w: 0,
              h: 0,
            }
          : null
      const pistaOnTop = (x: number, y: number) =>
        !!document.elementFromPoint(x, y)?.closest('[data-testid="pista-dock"]')
      const inScroller = (y: number) => !!scb && y >= scb.top && y <= scb.bottom
      const coveredCards = [...(gridEl?.querySelectorAll(`[data-testid="${card}"]`) ?? [])]
        .filter((c) => {
          const r = c.getBoundingClientRect()
          const cx = (r.left + r.right) / 2
          return [(r.top + r.bottom) / 2, r.bottom - 4].some(
            (y) => inScroller(y) && pistaOnTop(cx, y),
          )
        })
        .map((c) => (c.querySelector('button')?.textContent ?? '').trim())
      const headerPoints: Array<[number, number]> = hb
        ? [
            [hb.left + 8, (hb.top + hb.bottom) / 2],
            [hb.right - 8, (hb.top + hb.bottom) / 2],
            [(hb.left + hb.right) / 2, hb.bottom - 2],
          ]
        : []
      const sc = scroller
      return {
        hubVisivel: !!document.querySelector(`nav[aria-label="${nav}"]`),
        expanded: dockEl?.getAttribute('data-expanded') ?? null,
        dock: box(dockEl),
        surface: sb,
        slot: box(document.querySelector('[data-pista-slot]')),
        header: hb,
        scroller: scb,
        grid: gb,
        overlapHeaderPx: inter(sb, hb),
        overlapScrollerPx: inter(sb, scb),
        overlapGridVisivelPx: inter(sb, visGrid),
        headerCoberto: headerPoints.some(([x, y]) => pistaOnTop(x, y)),
        cardsCobertos: coveredCards,
        gradeCoberta: coveredCards.length > 0,
        rolagemTerminaAcimaDoPista: scb && sb ? scb.bottom <= sb.top : null,
        rolagem: sc ? { top: sc.scrollTop, max: sc.scrollHeight - sc.clientHeight } : null,
      }
    },
    { nav: H.nav, grid: H.grid, card: H.card },
  )
}

// Abre o diagrama no editor e espera o produtor real gravar a miniatura. A prova
// do enquadramento vem dos pixels da imagem gravada, sem contar o papel.
async function editorThumb(title: string, id: string) {
  const H = HUBS[1]
  if (!(await openHub(H))) {
    editorThumbs.push({ title, id, written: false, probe: 'hub sem grade' })
    return
  }
  await page
    .getByTestId(H.card)
    .filter({ hasText: title })
    .first()
    .locator('button')
    .first()
    .click({ timeout: ACT })
  await page
    .locator('.excalidraw canvas')
    .first()
    .waitFor({ state: 'visible', timeout: 30_000 })
    .catch(() => notes.push(`editor de "${title}" não abriu em 30 s`))
  const written = await waitUntil(
    page,
    `miniatura de "${title}"`,
    async () =>
      !!(
        (await page.evaluate((i) => (window as any).api.diagrams.get(i), id)) as {
          thumbnail?: string | null
        } | null
      )?.thumbnail,
    30_000,
    notes,
  )
  await shim()
  const probe = written
    ? await page.evaluate(async (i) => {
        const d = (await (window as any).api.diagrams.get(i)) as { thumbnail: string; scene: { elements: Array<{ type: string }> } }
        const img = new Image()
        img.src = d.thumbnail
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        const ctx = c.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const px = ctx.getImageData(0, 0, c.width, c.height).data
        let firstRow = c.height
        let lastRow = -1
        let transparent = 0
        let opaque = 0
        let lum = 0
        for (let k = 0; k < px.length; k += 4) {
          if (px[k + 3] < 8) transparent++
          else if (px[k + 3] > 200) {
            const contrast = Math.max(
              Math.abs(px[k] - px[0]),
              Math.abs(px[k + 1] - px[1]),
              Math.abs(px[k + 2] - px[2]),
            )
            if (contrast > 24) {
              const y = Math.floor(k / 4 / c.width)
              firstRow = Math.min(firstRow, y)
              lastRow = Math.max(lastRow, y)
            }
            opaque++
            lum += (0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2]) / 255
          }
        }
        const n = px.length / 4
        return {
          hasFrame: d.scene.elements.some((el) => el.type === 'frame'),
          alturaConteudo: Math.max(0, lastRow - firstRow + 1),
          prefixo: d.thumbnail.slice(0, 22),
          bytes: d.thumbnail.length,
          w: c.width,
          h: c.height,
          transparentePct: Number((transparent / n).toFixed(3)),
          luminanciaOpacos: opaque ? Number((lum / opaque).toFixed(3)) : null,
        }
      }, id)
    : null
  editorThumbs.push({ title, id, written, probe })
  await backToDiagrams
    .click({ timeout: ACT })
    .catch(() => notes.push(`sem "Voltar para diagramas" após "${title}"`))
  await sleep(800)
}

async function interactionShots(H: Hub, theme: string) {
  const at = `${H.key}-hub_${theme}_cheia`
  const log = (state: string, ok: boolean, evidence: unknown) => {
    interactionLog.push({ at, state, ok, evidence })
    say(`${ok ? 'ok' : 'FALHOU'} ${at} ${state} ${JSON.stringify(evidence).slice(0, 240)}`)
  }
  if (!(await openHub(H))) {
    for (const s of INTERACTION_STATES) log(s, false, { motivo: 'hub sem grade' })
    return
  }
  await ensurePista(false)
  const base = await cssMs('--duration-base')
  const fast = await cssMs('--duration-fast')
  const target = await pickCard(H)
  const title = (
    await target
      .locator('button')
      .first()
      .innerText()
      .catch(() => '')
  ).trim()
  const hb = await boxOf(hubHeader(H))
  // Ponto neutro: o título do header não é droppable nem tem hover.
  const park = () => page.mouse.move(hb.x + 24, hb.y + hb.height / 2)
  await park()
  await blur()
  await sleep(base + 100)
  const cardBox = await boxOf(target)

  // Hover: mouse parado sobre o card, captura depois de --duration-base.
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height * 0.4)
  await sleep(base + 80)
  const hover = await target.evaluate((el) => {
    const inner = el.firstElementChild as HTMLElement
    const cs = getComputedStyle(inner)
    return {
      hover: inner.matches(':hover'),
      translate: cs.translate,
      sombra: cs.boxShadow !== 'none',
    }
  })
  await shot(`${at}_hover.png`, { clip: await padClip(cardBox, 48) })
  log('hover', hover.hover, { title, base, ...hover })

  // Press: botão mantido sobre o card. Solta no header: passa dos 6 px do
  // dnd-kit (o drag ativa) e termina fora de qualquer pasta, e o click não cai
  // no botão do card, então nada abre nem muda de pasta.
  const folderBefore = (await hubItems(H)).find((i) => i.title === title)?.folderId
  await page.mouse.down()
  await sleep(fast + 80)
  const press = await target.evaluate((el) => {
    const inner = el.firstElementChild as HTMLElement
    const cs = getComputedStyle(inner)
    return { active: inner.matches(':active'), scale: cs.scale }
  })
  await shot(`${at}_press.png`, { clip: await padClip(cardBox, 48) })
  await page.mouse.move(hb.x + 24, hb.y + hb.height / 2, { steps: 8 })
  await page.mouse.up()
  await sleep(500)
  const stillHub = await hubNav(H)
    .isVisible()
    .catch(() => false)
  const folderAfter = (await hubItems(H)).find((i) => i.title === title)?.folderId
  log('press', press.active && stillHub && folderBefore === folderAfter, {
    title,
    fast,
    ...press,
    hubAindaAberto: stillHub,
    pastaAntes: folderBefore,
    pastaDepois: folderAfter,
  })
  if (!stillHub) await openHub(H)

  // Foco de teclado no card: focus() programático não acende :focus-visible;
  // Shift+Tab e Tab de volta, sim.
  await park()
  const cardBtn = (await pickCard(H)).locator('button').first()
  await cardBtn.focus({ timeout: ACT })
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await sleep(base)
  const fc = await activeInfo(H)
  await shot(`${at}_foco-card.png`, { clip: await padClip(await boxOf(await pickCard(H)), 48) })
  log('foco-card', fc.focusVisible && fc.inCard, fc)

  // Foco de teclado numa linha da sidebar que não é a ativa.
  const row = hubNav(H).getByRole('button', { name: /^Sem pasta/ })
  await row.focus({ timeout: ACT })
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await sleep(base)
  const fs = await activeInfo(H)
  await shot(`${at}_foco-sidebar.png`, {
    clip: await padClip(await boxOf(hubNav(H).locator('xpath=ancestor::aside[1]')), 0),
  })
  log('foco-sidebar', fs.focusVisible && fs.inNav && fs.text.startsWith('Sem pasta'), fs)
  await blur()

  // Pasta selecionada: a linha ativa da sidebar.
  const folderName = H.key === 'design' ? DESIGN_FOLDERS[0].name : DIAGRAM_FOLDERS[0].name
  const folderRow = hubNav(H)
    .getByRole('button', { name: new RegExp(`^${folderName}`) })
    .first()
  await folderRow.click({ timeout: ACT })
  await sleep(900)
  await park()
  await blur()
  await sleep(base)
  const current = await folderRow.getAttribute('aria-current')
  await shot(`${at}_pasta-ativa.png`)
  log('pasta-ativa', current === 'page', { folderName, ariaCurrent: current })
  await recentRow(H).click({ timeout: ACT })
  await sleep(600)
}

let exitCode = 0
try {
  await setWin(1600, 1000)
  await waitBoot()
  await requireFrames('boot')

  // Sessões stub: o Pista com cards tem a altura real ao abrir.
  for (const r of REPOS) {
    await blur()
    await spawnSession(page, r)
    await waitUntil(
      page,
      `sessão ${r}`,
      async () => (await liveGlobal(page)).some((s) => s.repo?.id === r && !!s.ccSessionId),
      20_000,
      notes,
    )
    await closeOverlays(page)
  }
  const web = (await liveGlobal(page)).find((s) => s.repo?.id === 'demo-web')
  const webPid = web?.ccSessionId
    ? (fake.readSessionFiles().find((f) => f.data.sessionId === web.ccSessionId)?.data.pid ?? null)
    : null
  if (webPid !== null) fake.setStatus(webPid, 'busy')
  else notes.push('demo-web sem stub: Pista sem card trabalhando')

  // Dados fictícios pelo MCP do próprio app (sem sessão: as tools de design e de
  // diagrama não dependem dela).
  const mcp = await connectMcp(UD)
  const call = async (tool: string, args: Record<string, unknown>) => {
    try {
      return (await mcp.call(tool, args)) as any
    } catch (e) {
      notes.push(`${tool} falhou: ${(e as Error).message.split('\n')[0].slice(0, 200)}`)
      return null
    }
  }
  for (const f of DESIGN_FOLDERS) await call('design_folder_create', f)
  for (const d of DESIGN_DOCS) {
    const created = await call('design_document_create', {
      title: d.title,
      ...(d.folder ? { folder: d.folder } : {}),
    })
    const docId: string | undefined = created?.document?.id
    if (!docId) continue
    seeded.designs++
    const ab = await call('design_artboard_create', {
      docId,
      name: 'Capa',
      width: 1280,
      height: 800,
      html: d.html,
    })
    // Sem o finish, o card mostra o selo "Claude editando".
    if (ab?.artboard?.id)
      await call('design_nodes_finish', { artboardId: ab.artboard.id, summary: 'Primeira versão' })
    // Arquivar é IPC do renderer (o mesmo do menu do card); não há tool MCP.
    if (d.archived)
      await page
        .evaluate((id) => (window as any).api.design.documentArchive(id), docId)
        .catch((e) => notes.push(`arquivar "${d.title}": ${(e as Error).message.split('\n')[0]}`))
  }
  for (const f of DIAGRAM_FOLDERS) await call('diagram_folder_create', f)
  const diagramIds: Record<string, string> = {}
  for (const d of DIAGRAMS) {
    const created = await call('diagram_create', {
      title: d.title,
      // O schema do diagram_create exige summary (linha do changelog da versão).
      summary: `Seed do cenário de capturas dos hubs: ${d.title}`,
      ...d.args,
      ...(d.folder ? { folder: d.folder } : {}),
    })
    const id: string | undefined = created?.diagram?.id
    if (id) diagramIds[d.title] = id
  }
  seeded.diagramas = Object.keys(diagramIds).length
  notes.push(`diagramas criados: ${seeded.diagramas}/${DIAGRAMS.length}`)

  // Reload: os stores dos hubs rehidratam com o que foi semeado.
  await page.reload()
  await waitBoot()
  await requireFrames('reload pós-seed')
  await sleep(1200)

  // Miniaturas do editor atual.
  for (const d of DIAGRAMS.filter((x) => x.editorThumb && diagramIds[x.title]))
    await editorThumb(d.title, diagramIds[d.title])

  // Duas fixtures separadas preservam os PNGs produzidos pelo editor.
  for (const d of DIAGRAMS.filter((x) => !x.editorThumb).slice(0, 2)) {
    if (!diagramIds[d.title]) continue
    await page.evaluate(async (id) => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 300
      const ctx = canvas.getContext('2d')!
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 4
      ctx.strokeRect(32, 104, 136, 92)
      ctx.strokeRect(312, 104, 136, 92)
      ctx.beginPath()
      ctx.moveTo(168, 150)
      ctx.lineTo(312, 150)
      ctx.stroke()
      await (window as any).api.diagrams.setThumbnail(id, canvas.toDataURL())
    }, diagramIds[d.title])
  }

  // Miniaturas do Design: o hub dispara o backfill ao montar (fila de screenshot).
  await openHub(HUBS[0])
  const activeDocs = DESIGN_DOCS.filter((d) => !d.archived).map((d) => d.title)
  await waitUntil(
    page,
    'miniaturas do Design',
    async () => {
      const items = await hubItems(HUBS[0])
      return activeDocs.every((t) => !!items.find((i) => i.title === t)?.thumbnailVersion)
    },
    45_000,
    notes,
  )
  const designItems = await hubItems(HUBS[0])
  const designThumbs = designItems.filter((i) => !!i.thumbnailVersion).length
  notes.push(`designs ativos com miniatura: ${designThumbs}/${designItems.length}`)

  for (const T of THEMES) {
    await page.evaluate((id) => (window as any).api.prefs.set('theme', { presetId: id }), T.id)
    await page.reload()
    await waitBoot()
    await requireFrames(`tema ${T.id}`)
    await sleep(1200)
    const W = FULL
    await setWin(W.w, W.h)
    for (const H of HUBS) {
      const name = `${H.key}-hub_${T.name}_${W.tag}`
      // Sem grade a medida do Pista daria PASS vazio: só a captura fica.
      const hasGrid = await openHub(H)
      await ensurePista(false)
      await page.mouse.move(W.w - 4, Math.round(W.h / 2))
      await sleep(600)
      if (hasGrid && H.key === 'diagrams') {
        for (const d of DIAGRAMS.filter((x) => !x.editorThumb).slice(0, 2)) {
          const image = page.getByTestId(H.card).filter({ hasText: d.title }).locator('img')
          const ok = await image.evaluate(async (el: HTMLImageElement) => {
            await el.decode()
            const canvas = document.createElement('canvas')
            canvas.width = el.naturalWidth
            canvas.height = el.naturalHeight
            const ctx = canvas.getContext('2d')!
            ctx.drawImage(el, 0, 0)
            if (ctx.getImageData(0, 0, 1, 1).data[3] !== 0) return false
            ctx.globalCompositeOperation = 'destination-over'
            ctx.fillStyle = getComputedStyle(el).backgroundColor
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
            const ink = ctx.getImageData(32, 150, 1, 1).data
            return a === 255 && Math.max(r, g, b) < 96 && Math.min(ink[0], ink[1], ink[2]) > 200
          }, undefined, { timeout: ACT }).catch(() => false)
          legacyThumbs.push({ title: d.title, theme: T.id, ok })
        }
      }
      await shot(`${name}.png`)
      if (hasGrid)
        pistaMeasures.push({
          hub: H.key,
          tema: T.id,
          largura: W.tag,
          estado: 'recolhido',
          ...(await pistaCover(H)),
        })
      await ensurePista(true)
      await sleep(900)
      await shot(`${name}_pista-aberta.png`)
      if (hasGrid)
        pistaMeasures.push({
          hub: H.key,
          tema: T.id,
          largura: W.tag,
          estado: 'aberto',
          ...(await pistaCover(H)),
        })
      await ensurePista(false)
    }
    if (INTERACTION_THEMES.includes(T.id)) {
      for (const H of HUBS) {
        // Uma interação que quebra não derruba os temas seguintes: os estados
        // que faltaram entram como falha no check.
        try {
          await interactionShots(H, T.name)
        } catch (e) {
          if (e instanceof NoFrames) throw e
          const erro = (e as Error).message.split('\n')[0]
          const at = `${H.key}-hub_${T.name}_cheia`
          notes.push(`interações ${at}: ${erro}`)
          await page.mouse.up().catch(() => {})
          await closeOverlays(page).catch(() => {})
          for (const s of INTERACTION_STATES)
            if (!interactionLog.some((i) => i.at === at && i.state === s))
              interactionLog.push({ at, state: s, ok: false, evidence: { erro } })
        }
      }
      // Estreito: o hub abre na largura cheia (nenhum clique depende do layout
      // de 900 px) e só a captura acontece com o viewport emulado.
      for (const H of HUBS) {
        try {
          await openHub(H)
          await ensurePista(false)
          await withViewport(NARROW.w, NARROW.h, async () => {
            const inner = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
            narrowMeasures.push({ hub: H.key, tema: T.id, ...inner })
            notes.push(
              `viewport ${NARROW.tag} ${H.key}/${T.id}: innerWidth ${inner.w} × ${inner.h}`,
            )
            await page.mouse.move(NARROW.w - 4, Math.round(NARROW.h / 2))
            await sleep(600)
            await shot(`${H.key}-hub_${T.name}_${NARROW.tag}.png`)
            narrowControls.push({ hub: H.key, tema: T.id, issues: await checkNarrowControls(H) })
          })
        } catch (e) {
          if (e instanceof NoFrames) throw e
          notes.push(`estreito ${H.key}/${T.id}: ${(e as Error).message.split('\n')[0]}`)
        }
      }
    }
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
notes.push(`prefers-reduced-motion nativo: ${nativeReducedMotion}`)

// ---------------- checks do set de capturas ----------------
const names = new Set(files.map((f) => f.name))
const expected: string[] = []
for (const T of THEMES) {
  for (const H of HUBS) {
    const name = `${H.key}-hub_${T.name}_${FULL.tag}`
    expected.push(`${name}.png`, `${name}_pista-aberta.png`)
  }
  if (INTERACTION_THEMES.includes(T.id))
    for (const H of HUBS) {
      for (const s of INTERACTION_STATES) expected.push(`${H.key}-hub_${T.name}_cheia_${s}.png`)
      expected.push(`${H.key}-hub_${T.name}_${NARROW.tag}.png`)
    }
}
const missing = expected.filter((n) => !names.has(n))
// Por tema de interação: uma linha por hub em cada estado e uma medida do estreito.
const perHubRuns = THEMES.filter((t) => INTERACTION_THEMES.includes(t.id)).length * HUBS.length
check('rodada', exitCode === 0 ? 'PASS' : 'FAIL', { exitCode, temas: THEMES.map((t) => t.id) })
check(
  'seed',
  seeded.designs === DESIGN_DOCS.length && seeded.diagramas === DIAGRAMS.length ? 'PASS' : 'FAIL',
  {
    designs: `${seeded.designs}/${DESIGN_DOCS.length}`,
    diagramas: `${seeded.diagramas}/${DIAGRAMS.length}`,
  },
)
check(
  'viewport-900',
  perHubRuns === 0
    ? 'N-A'
    : narrowMeasures.length === perHubRuns &&
        narrowMeasures.every((m) => Math.abs(m.w - NARROW.w) <= 4)
      ? 'PASS'
      : 'FAIL',
  {
    esperadas: perHubRuns,
    medidas: narrowMeasures,
    png: files.filter((f) => f.name.endsWith(`_${NARROW.tag}.png`)),
  },
)
check(
  'controles-900',
  perHubRuns === 0
    ? 'N-A'
    : narrowControls.length === perHubRuns && narrowControls.every((m) => !m.issues.length)
      ? 'PASS'
      : 'FAIL',
  { esperadas: perHubRuns, medidas: narrowControls },
)
check('capturas-completas', missing.length === 0 ? 'PASS' : 'FAIL', {
  esperadas: expected.length,
  geradas: files.length,
  faltando: missing.slice(0, 20),
})
const editorOk = editorThumbs.filter(({ written, probe }) => {
  const hasFrame = (probe as { hasFrame?: boolean } | null)?.hasFrame === true
  return written && editorThumbnailVisible(probe, hasFrame)
})
check('miniatura-editor', editorOk.length === 3 ? 'PASS' : 'FAIL', {
  validas: editorOk.length,
  porDiagrama: editorThumbs,
})
const legacyOk = legacyThumbs.filter((l) => l.ok)
check('miniatura-legada', legacyOk.length === 2 * THEMES.length ? 'PASS' : 'FAIL', {
  validas: legacyOk.length,
  porTema: legacyThumbs,
})
const byState = (s: string) => interactionLog.filter((i) => i.state === s)
for (const s of INTERACTION_STATES) {
  const rows = byState(s)
  // Linha faltando (rodada abortada antes) também é falha, não PASS parcial.
  const status: Status =
    perHubRuns === 0
      ? 'N-A'
      : rows.length === perHubRuns && rows.every((r) => r.ok)
        ? 'PASS'
        : 'FAIL'
  check(`interacao-${s}`, status, {
    linhas: `${rows.length}/${perHubRuns}`,
    falhas: rows.filter((r) => !r.ok).map((r) => ({ at: r.at, evidencia: r.evidence })),
  })
}
const pm = pistaMeasures as Array<Record<string, any>>
const where = (m: Record<string, any>) => `${m.hub}/${m.tema}/${m.largura}/${m.estado}`
check(
  'pista-cobre-header',
  pm.length === 0 ? 'N-A' : pm.some((m) => m.headerCoberto) ? 'FAIL' : 'PASS',
  { onde: pm.filter((m) => m.headerCoberto).map(where) },
)
check(
  'pista-cobre-grade',
  pm.length === 0 ? 'N-A' : pm.some((m) => m.gradeCoberta) ? 'FAIL' : 'PASS',
  {
    onde: pm.filter((m) => m.gradeCoberta).map((m) => `${where(m)}: ${m.cardsCobertos.join(', ')}`),
  },
)
// O "failed to deserialize layout" do dockview é conhecido em perfil novo (ver
// wave2-design-review.ts); fica contado à parte, não some.
const knownConsole = consoleErrors.filter((t) => /dockview: failed to deserialize layout/.test(t))
const otherConsole = consoleErrors.filter((t) => !knownConsole.includes(t))
check('console', otherConsole.length === 0 ? 'PASS' : 'FAIL', {
  total: consoleErrors.length,
  conhecidos: knownConsole.length,
  outros: otherConsole.slice(0, 10),
})
const rows = Object.entries(checks)
const summary = {
  pass: rows.filter(([, v]) => v.status === 'PASS').length,
  fail: rows.filter(([, v]) => v.status === 'FAIL').length,
  na: rows.filter(([, v]) => v.status === 'N-A').length,
  falhas: rows.filter(([, v]) => v.status === 'FAIL').map(([k]) => k),
}

writeFileSync(join(OUT, 'pista-cobertura.json'), JSON.stringify(pistaMeasures, null, 2))
writeFileSync(
  join(OUT, 'console.json'),
  JSON.stringify(
    {
      total: consoleErrors.length,
      conhecidos: knownConsole.length,
      outros: otherConsole.length,
      mensagens: consoleErrors,
    },
    null,
    2,
  ),
)
writeFileSync(
  join(OUT, 'index.json'),
  JSON.stringify(
    { summary, checks, files, notes, editorThumbs, legacyThumbs, interacoes: interactionLog },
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
say(`índice: ${join(OUT, 'index.json')}`)
process.exit(exitCode)
