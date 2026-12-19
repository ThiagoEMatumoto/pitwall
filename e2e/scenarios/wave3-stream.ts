// Depois do build com dependências nativas do Electron, rode:
// xvfb-run -a -s '-screen 0 1920x1080x24' node --import tsx e2e/scenarios/wave3-stream.ts
// Dois terminais, sem copiar perfis ou usar APIs pagas. PW_STREAM_SECONDS reduz
// a janela para depuração. A medição comparável usa o default de 60 segundos.
// PW_STREAM_BUSY=1 mantém ambas busy durante streaming, atualizando o índice
// e a contagem de tokens junto com o JSONL, sem alternar o status.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createFakeHome } from '../driver/fake-home'
import { cleanCopy } from '../driver/crew-seed'
import { launchApp, writeCopyPrefs } from '../driver/launch'
import { goToArea, waitReady } from '../driver/nav'
import { noisyStub } from '../driver/noisy-stub'
import * as perf from '../driver/perf'
import { require as tsxRequire } from 'tsx/cjs/api'

// A fixture local encontra o exemplo anonimizado por __dirname (CommonJS).
const { buildLongMotherLines } = tsxRequire(
  '../../electron/main/services/__fixtures__/long-mother-jsonl.ts',
  import.meta.url,
) as typeof import('../../electron/main/services/__fixtures__/long-mother-jsonl')

const busy = process.env.PW_STREAM_BUSY === '1'
const seconds = Number(process.env.PW_STREAM_SECONDS ?? 60)
assert(Number.isFinite(seconds) && seconds >= 5 && seconds <= 60)
const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const repo = { label: 'LabStreaming', path: join(fake.root, 'demo') }
const noiseFlag = join(fake.root, 'noise')
const stub = join(fake.root, 'bin', 'perf-claude.sh')
const options = {
  userDataDir,
  env: { ...fake.env, CM_PERF: '1', CM_DRIVE_SAFE: '1', CM_DISABLE_WAYLAND: '1' },
}
const stops: Array<() => void> = []
try {
  mkdirSync(repo.path)
  mkdirSync(userDataDir)
  writeFileSync(stub, noisyStub(fake.sessionsDir, fake.logDir, noiseFlag), { mode: 0o755 })
  const boot = await launchApp(options)
  await boot.app.close()
  const now = Date.now()
  await cleanCopy(userDataDir, (db) => {
    db.run('INSERT INTO projects (id,name,created_at,updated_at,position) VALUES (?,?,?,?,?)',
      ['demo', 'Demo', now, now, 0])
    db.run('INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES (?,?,?,?,?,?)',
      ['repo', 'demo', repo.label, repo.path, 0, now])
  })
  writeCopyPrefs(userDataDir, {
    claude_command: stub,
    vault_root: fake.root,
    'app.showIntroOnBoot': 'false',
    'session.defaultPaneMode': JSON.stringify('terminal'),
  })
  const { app, page, mainOutput } = await launchApp(options)
  try {
    await page.evaluate('globalThis.__name ??= (f) => f')
    const result: Record<string, unknown> = {}
    const r1 = (n: number) => Math.round(n * 10) / 10
    const cpuNow = () => app.evaluate(() => ({ u: process.cpuUsage(), t: Date.now() }))
    const cpuPct = (a: { u: NodeJS.CpuUsage; t: number }, b: { u: NodeJS.CpuUsage; t: number }) =>
      r1(((b.u.user - a.u.user + b.u.system - a.u.system) / 1000 / (b.t - a.t)) * 100)

    await waitReady(page)
    result.driveSafe = mainOutput().includes('[drive-safe]')
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w?.unmaximize()
      w?.setSize(1600, 1000)
    })
    const live = () => page.evaluate(() => window.api.sessions.listLiveGlobal())
    const openOne = async (combo: string, first: boolean) => {
      const before = (await live()).length
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.press(combo)
      if (first) {
        const search = page.getByPlaceholder('Nova sessão — escolher repo…')
        await search.waitFor({ state: 'visible', timeout: 10_000 })
        await search.fill(repo.label)
        await search.press('Enter')
        await page.getByRole('button', { name: 'Abrir', exact: true }).click()
      }
      const t0 = Date.now()
      while ((await live()).length <= before) {
        if (Date.now() - t0 > 30_000) throw new Error(`sessão não abriu (${combo})`)
        await page.waitForTimeout(250)
      }
    }
    await goToArea(page, 'projects')
    await openOne('Control+n', true)
    await page.locator('.xterm-screen').first().waitFor({ state: 'visible', timeout: 20_000 })
    await openOne('Control+t', false)
    await page.waitForTimeout(1500)
    const files = readdirSync(fake.sessionsDir)
      .filter((f: string) => f.endsWith('.json'))
      .map((f: string) => join(fake.sessionsDir, f))
    const sessionIds = files.map((f: string) => JSON.parse(readFileSync(f, 'utf8')).sessionId as string)
    result.sessionsLive = (await live()).length
    assert.equal(result.sessionsLive, 2)
    assert.equal(files.length, 2)
    assert(sessionIds.every(Boolean) && new Set(sessionIds).size === 2)
    const projectDir = join(fake.home, '.claude', 'projects', 'perf')
    mkdirSync(projectDir, { recursive: true })
    const BASE = 20
    const STREAM = 520
    const all = buildLongMotherLines(BASE + STREAM)
    const perTurn = all.length / (BASE + STREAM)
    const transcripts = sessionIds.map((id: string) => {
      const p = join(projectDir, `${id}.jsonl`)
      writeFileSync(p, all.slice(0, BASE * perTurn).join('\n') + '\n')
      return p
    })
    await page.waitForTimeout(3000)

    await perf.installPerfProbe(page)
    await perf.markPerf(page, 'idle-2sessions')
    const c0 = await cpuNow()
    await page.waitForTimeout(Math.min(20_000, seconds * 1000))
    const c1 = await cpuNow()
    const updateBusy = () => {
      for (const file of files) {
        const session = JSON.parse(readFileSync(file, 'utf8'))
        writeFileSync(file, JSON.stringify({ ...session, status: 'busy', updatedAt: Date.now() }))
      }
    }
    let streamingBusy = busy
    if (busy) {
      result.streamingBusy = true
      updateBusy()
    }
    writeFileSync(noiseFlag, '1')
    let turn = BASE
    const timer = setInterval(() => {
      if (turn >= BASE + STREAM) return
      const lines = all.slice(turn * perTurn, (turn + 1) * perTurn)
      if (streamingBusy) {
        const last = JSON.parse(lines[lines.length - 1])
        last.message.usage.input_tokens += turn
        last.message.usage.output_tokens += turn
        lines[lines.length - 1] = JSON.stringify(last)
      }
      for (const p of transcripts) appendFileSync(p, lines.join('\n') + '\n')
      if (streamingBusy) updateBusy()
      turn += 1
    }, 300)
    stops.push(() => clearInterval(timer))
    await perf.markPerf(page, 'streaming')
    await page.waitForTimeout(seconds * 1000)
    const c2 = await cpuNow()
    streamingBusy = false

    // Turnos: cada sessão alterna busy↔idle a cada 3 s, defasadas em 1,5 s.
    let flips = 0
    const flip = (i: number) => {
      const f = files[i]
      const d = JSON.parse(readFileSync(f, 'utf8'))
      d.status = d.status === 'busy' ? 'idle' : 'busy'
      d.updatedAt = Date.now()
      writeFileSync(f, JSON.stringify(d))
      flips += 1
    }
    const t1 = setInterval(() => flip(0), 3000)
    let t2: ReturnType<typeof setInterval> | null = null
    const delay = setTimeout(() => (t2 = setInterval(() => flip(1), 3000)), 1500)
    stops.push(() => {
      clearInterval(t1)
      clearTimeout(delay)
      if (t2) clearInterval(t2)
    })
    await perf.markPerf(page, 'turns')
    await page.waitForTimeout(seconds * 1000)
    const c3 = await cpuNow()
    for (const stop of stops.splice(0)) stop()
    const raw = await perf.collectPerf(page)
    result.mainCpuPct = { idle: cpuPct(c0, c1), streaming: cpuPct(c1, c2), turns: cpuPct(c2, c3) }
    result.statusFlips = flips
    result.turnsAppended = turn - BASE
    const lines = perf.parsePerfLines(mainOutput())
    const phases = perf.withMainLines(perf.summarizePerf(raw), lines).map((p) => ({
      phase: p.phase,
      durationMs: p.durationMs,
      renderer: p.counters,
      longTasks: p.longTasks,
      main: p.main.map((m) => ({
        graph: m.spans['graph.rebuild'],
        published: m.ipcOut['session-graph:updated'] ?? 0,
        global: m.ipcOut['session:activity:global'] ?? 0,
        activity: m.ipcOut['session:activity'] ?? 0,
        pty: m.ipcOut['pty:data'] ?? 0,
      })),
    }))
    result.phases = phases
    console.log(JSON.stringify(result, null, 2))
    assert(result.driveSafe)
    assert(raw.end.totals)
    for (const name of ['streaming', 'turns']) {
      const phase = phases.find((p) => p.phase === name)
      assert(phase?.main.some((m) => m.pty > 0), `Sem saída de terminal em ${name}`)
      if (seconds === 60) {
        if (busy && name === 'streaming') {
          assert(phase.main.reduce((sum, m) => sum + m.global, 0) > 10, 'Poucos batches globais em busy')
        }
        assert(phase.main.some((m) => m.activity > 0), `Sem atividade JSONL em ${name}`)
      }
    }
    assert(phases.find((p) => p.phase === 'turns')?.main.some((m) => m.graph?.n))
    writeFileSync(process.env.PW_STREAM_OUT ?? 'wave3-stream.json', JSON.stringify(result, null, 2) + '\n')
  } finally {
    for (const stop of stops) stop()
    await app.close()
  }
} finally {
  fake.cleanup()
}
