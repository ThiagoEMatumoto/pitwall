/** @vitest-environment node */
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyAllMigrations, seedRepos } from '../services/attention/attention-test-harness'
import * as handoffs from '../services/handoff-store'
import { setMotherPin } from '../services/mother-pins-store'
import { listCodexHistory, listEndedSessions, listRepoSessions } from './session-history'

let db: Database.Database
let home: string
vi.mock('../services/db', () => ({ getDb: () => db }))
vi.mock('../services/session-activity', () => ({
  buildSessionsFileIndexAsync: async () => new Map(),
  readHistoryTitle: async () => 'Transcript name',
  ptyStatusFor: () => 'working',
}))
vi.mock('../services/transcript-path', () => ({
  get PROJECTS_ROOT() {
    return home
  },
  findTranscriptPath: () => null,
}))

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'pw-history-'))
  mkdirSync(join(home, 'demo'))
  vi.stubEnv('CODEX_HOME', home)
  db = new Database(':memory:')
  applyAllMigrations(db)
  seedRepos(db)
})

afterEach(() => {
  db.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function claude(title: string | null, cc = randomUUID()) {
  const id = randomUUID()
  db.prepare(
    `INSERT INTO sessions (id, provider, cc_session_id, repo_id, title, title_source, status, started_at, ended_at)
              VALUES (?, 'claude', ?, 'r1', ?, 'manual', 'exited', 100, 200)`,
  ).run(id, cc, title)
  writeFileSync(join(home, 'demo', cc + '.jsonl'), '{}\n')
  return { id, cc }
}

function codex(title: string, original?: string) {
  const id = randomUUID()
  const launch = {
    codexOrigin: { session: original ?? id, started: 300 },
    codexThreadId: randomUUID(),
  }
  db.prepare(
    `INSERT INTO sessions (id, provider, repo_id, title, status, started_at, ended_at, launch_json, spawn_args)
              VALUES (?, 'codex', 'r2', ?, 'exited', ?, 500, ?, ?)`,
  ).run(
    id,
    title,
    original ? 400 : 300,
    JSON.stringify(launch),
    JSON.stringify({ cwd: home, codexNative: true }),
  )
  return id
}

function delegate(mother: string, child: string, repo: string) {
  const h = handoffs.create({
    motherSessionId: mother,
    targetRepoId: repo,
    task: 'Review',
    composedPrompt: 'Review',
  })
  handoffs.markRunning(h.id, child)
  handoffs.report(h.id, 'done')
  handoffs.dismiss(h.id)
  return h.id
}

it('follows the conversation across repositories, providers, resumes and dismissed handoffs', async () => {
  const mother = claude('Design')
  const child = codex('Implementation')
  delegate(mother.id, child, 'r2')
  const resumed = codex('Implementation v2', child)
  const grandchild = claude('Review')
  const link = delegate(resumed, grandchild.id, 'r1')
  const ended = await listEndedSessions(new Set())
  expect(ended).toHaveLength(3)
  expect(ended[0]).toMatchObject({
    id: resumed,
    ccSessionId: resumed,
    provider: 'codex',
    isResumable: true,
    isChild: true,
    isMother: true,
    motherTitle: 'Design',
    repo: { id: 'r2' },
    name: 'Implementation v2',
  })
  expect(ended.find((s) => s.id === mother.id)).toMatchObject({ isMother: true, isChild: false })
  expect(ended.find((s) => s.id === grandchild.id)).toMatchObject({
    motherTitle: 'Implementation v2',
  })
  expect(await listCodexHistory(new Set())).toMatchObject([
    { sessionId: resumed, isChild: true, isMother: true },
  ])
  expect(await listRepoSessions(new Set(), 'r2')).toMatchObject([
    { id: resumed, motherTitle: 'Design' },
  ])
  handoffs.release(link)
  expect((await listEndedSessions(new Set())).find((s) => s.id === grandchild.id)).toMatchObject({
    isChild: false,
  })
})

it('keeps live conversations out of both histories and focuses the running instance in its repo', async () => {
  const original = codex('First')
  const resumed = codex('Second', original)
  const live = new Set([resumed])
  expect(await listEndedSessions(live)).toEqual([])
  expect(await listCodexHistory(live)).toEqual([])
  expect(await listRepoSessions(live, 'r2')).toMatchObject([
    { id: resumed, provider: 'codex', isLive: true, status: 'working' },
  ])
})

it('keeps unavailable Codex sessions visible, ignores missing Claude transcripts and preserves pins', async () => {
  const missing = codex('Unavailable')
  db.prepare('UPDATE sessions SET launch_json = NULL, spawn_args = NULL WHERE id = ?').run(missing)
  const pinned = claude('Manual')
  setMotherPin(pinned.cc, true, db)
  const old = claude('Deleted')
  rmSync(join(home, 'demo', old.cc + '.jsonl'))
  const ended = await listEndedSessions(new Set())
  expect(ended).toMatchObject([
    { id: missing, isResumable: false, isMother: false, isChild: false },
    { id: pinned.id, title: 'Manual', isMother: true, isChild: false },
  ])
})

it('does not cap search at 50 conversations or at the 200 most recent launches', async () => {
  for (let i = 0; i < 51; i++) codex('History ' + i)
  const oldest = claude('Oldest')
  db.prepare('UPDATE sessions SET started_at = 1, ended_at = 2 WHERE id = ?').run(oldest.id)
  for (let i = 0; i < 201; i++) claude('Same conversation', oldest.cc)
  expect(await listCodexHistory(new Set())).toHaveLength(51)
  expect(await listEndedSessions(new Set())).toHaveLength(52)
})

it('uses the transcript name for a mother in another repo even after moving the file', async () => {
  const mother = claude(null)
  const child = codex('Review')
  delegate(mother.id, child, 'r2')
  expect(await listCodexHistory(new Set())).toMatchObject([{ motherTitle: 'Transcript name' }])
  renameSync(join(home, 'demo'), join(home, 'moved'))
  expect(await listRepoSessions(new Set(), 'r1')).toMatchObject([
    { name: 'Transcript name', isMother: true },
  ])
  expect(await listRepoSessions(new Set(), 'r2')).toMatchObject([
    { motherTitle: 'Transcript name' },
  ])
})
