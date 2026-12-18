/** @vitest-environment node */
// O agregador lê o cache em páginas e cede a vez entre elas. Aqui o cache é
// escrito pelo produtor real (scan() sobre transcripts no formato do Claude Code)
// e o snapshot paginado tem de sair igual ao lido de uma vez, inclusive quando um
// scan regrava linhas no meio da leitura.
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrations } from './migrations/index'

const { ROOT } = vi.hoisted(() => ({
  ROOT: `${process.env.TMPDIR ?? '/tmp'}/cm-metrics-${process.pid}-${Date.now()}/projects`,
}))
const seam = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  sent: [] as Array<{ channel: string; payload: unknown }>,
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      {
        webContents: {
          send: (channel: string, payload: unknown) => seam.sent.push({ channel, payload }),
        },
      },
    ],
  },
}))
vi.mock('./db', () => ({ getDb: () => seam.db }))
vi.mock('./session-activity', () => ({ PROJECTS_ROOT: ROOT }))

import { clearSubagentCountCacheForTest } from './subagent-turns'
import { aggregate, refreshMetrics, scan, setAggregatePageForTest } from './metrics-service'

const DAY = 24 * 60 * 60 * 1000
const DIR = join(ROOT, '-home-u-repo')

function freshDb(): void {
  seam.db = new Database(':memory:')
  for (const m of migrations) {
    if (!m.disableForeignKeys) {
      m.up(seam.db)
      continue
    }
    seam.db.pragma('foreign_keys = OFF')
    try {
      m.up(seam.db)
    } finally {
      seam.db.pragma('foreign_keys = ON')
    }
  }
}

function line(obj: object): string {
  return JSON.stringify(obj) + '\n'
}

function transcript(id: string, daysAgo: number, agentCalls: number): string {
  const ts = new Date(Date.now() - daysAgo * DAY).toISOString()
  const base = { sessionId: id, cwd: '/home/u/repo', timestamp: ts }
  let out = line({ ...base, type: 'user', message: { role: 'user', content: 'oi' } })
  for (let i = 0; i < 1 + agentCalls; i++) {
    out += line({
      ...base,
      type: 'assistant',
      message: {
        role: 'assistant',
        model: i % 2 ? 'claude-sonnet-5-5' : 'claude-opus-5-5',
        content:
          i < agentCalls
            ? [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'Explore' } }]
            : [{ type: 'tool_use', name: 'Read', input: {} }],
        usage: {
          input_tokens: 10 + i,
          output_tokens: 20,
          cache_read_input_tokens: 5,
          cache_creation_input_tokens: 1,
        },
      },
    })
  }
  return out
}

function writeTranscripts(n: number): string[] {
  mkdirSync(DIR, { recursive: true })
  const paths: string[] = []
  for (let i = 0; i < n; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    const path = join(DIR, `${id}.jsonl`)
    // dias variados: janela de 7d, janela anterior (7–14d) e fora das duas.
    writeFileSync(path, transcript(id, (i * 3) % 20, i % 3))
    paths.push(path)
  }
  const sub = join(DIR, paths.length ? paths[0].slice(DIR.length + 1, -6) : 'x', 'subagents')
  mkdirSync(sub, { recursive: true })
  writeFileSync(sub + '/agent-a.jsonl', line({ type: 'assistant' }) + line({ type: 'assistant' }))
  return paths
}

const withoutClock = ({ generatedAt: _g, ...rest }: { generatedAt: number }) => rest

beforeEach(() => {
  rmSync(ROOT, { recursive: true, force: true })
  clearSubagentCountCacheForTest()
  freshDb()
})

afterAll(() => {
  setAggregatePageForTest(250)
  rmSync(join(ROOT, '..'), { recursive: true, force: true })
})

describe('aggregate paginado', () => {
  it('sai igual ao lido de uma vez, nas janelas com e sem anterior', async () => {
    writeTranscripts(30)
    await scan()
    const subagentTurns = seam.db
      .prepare('SELECT MAX(subagent_turns) AS n FROM metrics_session_cache')
      .get() as { n: number }
    expect(subagentTurns.n).toBe(2)

    for (const window of ['7d', '30d', 'all'] as const) {
      setAggregatePageForTest(10_000)
      const whole = await aggregate(window, false)
      setAggregatePageForTest(1)
      const paged = await aggregate(window, false)
      expect(withoutClock(paged)).toEqual(withoutClock(whole))
      expect(whole.perSession.length).toBeGreaterThan(0)
      if (window === '7d') expect(whole.previousTotals?.sessions).toBeGreaterThan(0)
    }
  })

  it('um scan que regrava linha já lida no meio da leitura não a conta duas vezes', async () => {
    const paths = writeTranscripts(200)
    await scan()
    const first = seam.db
      .prepare('SELECT transcript_path AS p FROM metrics_session_cache ORDER BY rowid LIMIT 1')
      .get() as { p: string }
    expect(paths).toContain(first.p)

    setAggregatePageForTest(1)
    const reading = aggregate('all', false) // a 1ª página é lida já nesta chamada
    appendFileSync(first.p, line({ type: 'user', timestamp: new Date().toISOString() }))
    let order = ''
    const rescan = scan().then(() => (order += 'scan,'))
    const snap = await reading.then((s) => ((order += 'aggregate,'), s))
    await rescan

    // O scan terminou antes do agregado: a regravação caiu no meio da leitura.
    expect(order).toBe('scan,aggregate,')
    const moved = seam.db
      .prepare('SELECT rowid AS r FROM metrics_session_cache WHERE transcript_path = ?')
      .get(first.p) as { r: number }
    expect(moved.r).toBeGreaterThan(200)
    const ids = snap.perSession.map((s) => s.ccSessionId)
    expect(ids).toHaveLength(200)
    expect(new Set(ids).size).toBe(200)
    expect(snap.totals.sessions).toBe(200)
  })
})

describe('refreshMetrics', () => {
  it('dois refresh concorrentes rodam um scan só e emitem um done só', async () => {
    writeTranscripts(30)
    seam.sent.length = 0
    await Promise.all([refreshMetrics(), refreshMetrics()])
    const progress = () =>
      seam.sent
        .filter((m) => m.channel === 'metrics:progress')
        .map((m) => m.payload as { processed: number; total: number; done: boolean })
    expect(progress()).toEqual([
      { processed: 25, total: 30, done: false },
      { processed: 30, total: 30, done: false },
      { processed: 30, total: 30, done: true },
    ])
    // Terminado, a vaga se libera: o próximo refresh roda um scan novo.
    await refreshMetrics()
    expect(progress().filter((p) => p.done)).toHaveLength(2)
  })

  it('só reescaneia: não devolve snapshot e não reprocessa transcript sem mudança', async () => {
    const [path] = writeTranscripts(3)
    expect(await refreshMetrics()).toBeUndefined()
    const before = seam.db
      .prepare('SELECT transcript_path AS p, scanned_at AS s FROM metrics_session_cache')
      .all() as Array<{ p: string; s: number }>
    expect(before).toHaveLength(3)

    await new Promise((r) => setTimeout(r, 5))
    appendFileSync(path, line({ type: 'user', timestamp: new Date().toISOString() }))
    await refreshMetrics()
    const after = new Map(
      (
        seam.db
          .prepare('SELECT transcript_path AS p, scanned_at AS s FROM metrics_session_cache')
          .all() as Array<{ p: string; s: number }>
      ).map((r) => [r.p, r.s]),
    )
    for (const r of before) {
      if (r.p === path) expect(after.get(r.p)).toBeGreaterThan(r.s)
      else expect(after.get(r.p)).toBe(r.s)
    }
  })
})
