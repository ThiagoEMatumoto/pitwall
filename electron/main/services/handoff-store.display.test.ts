/** @vitest-environment node */
// Caminho de EXIBIÇÃO dos handoffs (handoffs:list da UI, atenção, grafo) contra os
// gates de AÇÃO (get, boot-resume, bastão). Tudo real: o banco migrado, o
// transcript-path, o índice de transcripts (singleton) e um ~/.claude/projects
// temporário. Só o HOME é trocado, porque PROJECTS_ROOT é calculado no load.
import { mkdirSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrations } from './migrations/index'

const { HOME } = vi.hoisted(() => ({
  HOME: `${process.env.TMPDIR ?? '/tmp'}/cm-handoff-display-${process.pid}-${Date.now()}`,
}))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os')
  return { ...actual, homedir: () => HOME }
})
// readdirSync real, só contado: cada chamada é uma varredura síncrona de
// ~/.claude/projects na thread principal (o que o caminho de exibição não pode ter).
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs')
  return { ...actual, readdirSync: vi.fn(actual.readdirSync) }
})

let testDb: Database.Database
vi.mock('./db', () => ({ getDb: () => testDb }))

import * as store from './handoff-store'
import { resumeSweptChildren } from './handoff/boot-resume'
import { REFRESH_MIN_INTERVAL_MS, WANT_TTL_MS, transcriptIndex } from './transcript-index'
import { PROJECTS_ROOT, _resetTranscriptPathMemoForTests } from './transcript-path'
import type { Handoff } from '../../../shared/types/ipc'

function applyAllMigrations(db: Database.Database): void {
  for (const m of migrations) {
    if (m.disableForeignKeys) {
      db.pragma('foreign_keys = OFF')
      try {
        m.up(db)
      } finally {
        db.pragma('foreign_keys = ON')
      }
    } else {
      m.up(db)
    }
  }
}

const PROJECT_DIR = '-home-user-repo'
let seq = 0

function transcriptFile(cc: string): string {
  return join(PROJECTS_ROOT, PROJECT_DIR, `${cc}.jsonl`)
}

function writeTranscript(cc: string): void {
  mkdirSync(join(PROJECTS_ROOT, PROJECT_DIR), { recursive: true })
  writeFileSync(transcriptFile(cc), '{}\n')
}

// Filha interrompida pelos mesmos passos da vida real: create → markRunning com a
// linha da sessão da filha → failIfRunning (a PTY morreu).
function interruptedChild(): { handoff: Handoff; cc: string } {
  seq++
  const cc = `aaaaaaaa-bbbb-4ccc-8ddd-${String(seq).padStart(12, '0')}`
  const h = store.create({ targetRepoId: 'r1', task: `t${seq}`, composedPrompt: 'prompt' })
  testDb
    .prepare(
      `INSERT INTO sessions (id, repo_id, cc_session_id, status, started_at)
       VALUES (?, 'r1', ?, 'exited', ?)`,
    )
    .run(`child-${seq}`, cc, Date.now())
  store.markRunning(h.id, `child-${seq}`)
  store.failIfRunning(h.id, 'morreu')
  return { handoff: store.get(h.id)!, cc }
}

function displayed(id: string): Handoff {
  const h = store.listForDisplay().find((x) => x.id === id)
  if (!h) throw new Error(`handoff ${id} fora da lista`)
  return h
}

beforeAll(async () => {
  rmSync(HOME, { recursive: true, force: true })
  mkdirSync(join(PROJECTS_ROOT, PROJECT_DIR), { recursive: true })
  // Índice aquecido, como no boot (o registro do IPC dispara a 1ª varredura).
  await transcriptIndex.refresh()
})

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true })
})

beforeEach(() => {
  testDb = new Database(':memory:')
  testDb.pragma('foreign_keys = ON')
  applyAllMigrations(testDb)
  const now = Date.now()
  testDb
    .prepare(`INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1','P1',?,?)`)
    .run(now, now)
  testDb
    .prepare(
      `INSERT INTO repos (id, project_id, label, path, position, created_at)
       VALUES ('r1','p1','Repo 1','/tmp/r1',0,?), ('r2','p1','Repo 2','/tmp/r2',1,?),
              ('r3','p1','Repo 3','/tmp/r3',2,?)`,
    )
    .run(now, now, now)
  _resetTranscriptPathMemoForTests()
  vi.mocked(readdirSync).mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  testDb.close()
})

describe('exibição eventual × gates de ação exatos', () => {
  it('transcript que nasce tarde vira retomável depois do onGrow, sem a UI recarregar a lista', async () => {
    const emitted: Handoff[] = []
    const stop = store.watchResumableGrowth((h) => emitted.push(h))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const { handoff, cc } = interruptedChild()
      // Sem transcript ainda: a lista mostra não-retomável e pede o arquivo ao índice.
      expect(displayed(handoff.id).resumable).toBe(false)

      writeTranscript(cc)
      // Ninguém chama a lista de novo: é o próprio índice que revarre (o pedido do
      // want) e o watcher que emite a entidade já retomável — o handoff:updated
      // que faz a UI recarregar sozinha.
      await vi.advanceTimersByTimeAsync(REFRESH_MIN_INTERVAL_MS)
      await vi.waitFor(() => expect(emitted.map((h) => h.id)).toContain(handoff.id))

      expect(emitted.find((h) => h.id === handoff.id)!.resumable).toBe(true)
      expect(displayed(handoff.id).resumable).toBe(true)
    } finally {
      stop()
    }
  })

  it('interrompida antiga sem transcript não mantém o índice varrendo', async () => {
    // O transcript de uma interrupção de horas atrás não vai nascer: nem pedir o
    // arquivo (want) nem agendar varredura no miss (refreshSoon), senão cada
    // rebuild do grafo manteria uma varredura a cada 30 s para sempre.
    const { handoff, cc } = interruptedChild()
    testDb
      .prepare('UPDATE handoffs SET updated_at = ? WHERE id = ?')
      .run(Date.now() - WANT_TTL_MS - 1, handoff.id)
    const want = vi.spyOn(transcriptIndex, 'want')
    const refreshSoon = vi.spyOn(transcriptIndex, 'refreshSoon')
    try {
      expect(displayed(handoff.id).resumable).toBe(false)
      expect(want).not.toHaveBeenCalled()
      expect(refreshSoon).not.toHaveBeenCalled()
      // Se o transcript existe, a varredura que outro caminho fizer (a do boot,
      // a do grafo) o encontra e a exibição volta a ver.
      writeTranscript(cc)
      await transcriptIndex.refresh()
      expect(displayed(handoff.id).resumable).toBe(true)
    } finally {
      want.mockRestore()
      refreshSoon.mockRestore()
    }
  })

  it('o caminho de exibição não varre o disco de forma síncrona', () => {
    for (let i = 0; i < 5; i++) interruptedChild()
    vi.mocked(readdirSync).mockClear()

    const list = store.listForDisplay()

    expect(list.filter((h) => h.status === 'interrupted')).toHaveLength(5)
    expect(vi.mocked(readdirSync)).not.toHaveBeenCalled()
  })

  it('get(), boot-resume e o bastão continuam exatos com o índice ainda sem o arquivo', () => {
    const { handoff, cc } = interruptedChild()
    // O arquivo nasce DEPOIS da última varredura: o índice ainda não o conhece.
    writeTranscript(cc)

    expect(displayed(handoff.id).resumable).toBe(false)
    expect(store.get(handoff.id)!.resumable).toBe(true)

    const resume = vi.fn()
    expect(resumeSweptChildren([handoff.id], resume)).toEqual([handoff.id])
    expect(resume).toHaveBeenCalledWith(handoff.id, { origin: 'main' })
  })

  it('transcript apagado depois de indexado deixa de ser retomável na exibição', async () => {
    const { handoff, cc } = interruptedChild()
    writeTranscript(cc)
    await transcriptIndex.refresh()
    expect(displayed(handoff.id).resumable).toBe(true)

    unlinkSync(transcriptFile(cc))

    expect(displayed(handoff.id).resumable).toBe(false)
  })
})

describe('handoffs:list enxuto (listForDisplay)', () => {
  it('sem context_json, composed_prompt só no pending; o resto igual ao list()', () => {
    const pending = store.create({
      targetRepoId: 'r2',
      task: 'pendente',
      composedPrompt: 'prompt do gate',
      contextJson: '{"k":"v"}',
    })
    const { handoff: interrupted } = interruptedChild()
    const done = store.create({
      targetRepoId: 'r3',
      task: 'feito',
      composedPrompt: 'prompt enorme',
      contextJson: '{"k":"v"}',
    })
    testDb
      .prepare(`INSERT INTO sessions (id, repo_id, status, started_at) VALUES ('child-done', 'r3', 'exited', ?)`)
      .run(Date.now())
    store.markRunning(done.id, 'child-done')
    store.report(done.id, 'ok')

    const full = new Map(store.list().map((h) => [h.id, h]))
    const slim = store.listForDisplay()

    expect(slim.map((h) => h.id)).toEqual([...full.keys()])
    for (const h of slim) {
      const f = full.get(h.id)!
      expect(h.contextJson).toBeNull()
      expect(h.composedPrompt).toBe(h.status === 'pending' ? f.composedPrompt : '')
      expect({ ...h, contextJson: f.contextJson, composedPrompt: f.composedPrompt }).toEqual(f)
    }
    expect(slim.find((h) => h.id === pending.id)!.composedPrompt).toBe('prompt do gate')
    expect(full.get(interrupted.id)!.composedPrompt).toBe('prompt')
  })

  it('uma consulta preparada por chamada, qualquer que seja o número de filhas interrompidas', () => {
    for (let i = 0; i < 3; i++) interruptedChild()
    store.listForDisplay()
    const prepare = vi.spyOn(testDb, 'prepare')
    store.listForDisplay()
    const few = prepare.mock.calls.length

    for (let i = 0; i < 20; i++) interruptedChild()
    prepare.mockClear()
    store.listForDisplay()

    expect(prepare.mock.calls.length).toBe(few)
  })
})
