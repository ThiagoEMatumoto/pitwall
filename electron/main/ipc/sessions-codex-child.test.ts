/** @vitest-environment node */
// Filha Codex no modo nativo, contra os produtores reais: SQLite com as migrations,
// handoff-store, pty-manager, git worktree e um app-server simulado por stdio.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrations } from '../services/migrations/index'
import { installCodexStub } from '../services/test-support/codex-app-server'

const seam = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  handlers: new Map<string, (event: unknown, ...args: never[]) => unknown>(),
  wakes: [] as unknown[][],
}))
vi.mock('../services/db', () => ({ getDb: () => seam.db, handoffsInterruptedAtOpen: () => [] }))
vi.mock('../services/handoff/claude-trust', () => ({ preTrustClaudeDirs: () => true }))
vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TMPDIR ?? '/tmp'}/cm-test-userdata`, getVersion: () => '0' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: never[]) => unknown) =>
      seam.handlers.set(channel, fn),
    on: () => {},
  },
}))
vi.mock('../services/custom-env', () => ({
  sessionSpawnEnv: () => ({ PATH: process.env.PATH }),
  createSecretRedactor: () => (text: string) => text,
}))
vi.mock('../services/feature-memory', () => ({ featureMemory: { onSessionExit: () => {} } }))
vi.mock('../services/mcp/server', () => ({ getMcpRuntime: () => null }))
vi.mock('../services/notify', () => ({ broadcast: () => {} }))
vi.mock('../services/handoff/handoff-wake', () => ({
  wakeMotherFor: (...args: unknown[]) => {
    seam.wakes.push(args)
    return Promise.resolve()
  },
}))

import { registerSessionIpc, spawnSession } from './sessions'
import * as handoffStore from '../services/handoff-store'
import { nativeSessions, nativeCodex } from '../services/codex-native'
import { ptyManager } from '../services/pty-manager'
import { spawnHandoffChild } from '../services/handoff/spawn-child'
import { ensureChildWorkspace } from '../services/handoff/child-worktree'

let root: string
let repoDir: string
let stub: ReturnType<typeof installCodexStub>

function git(cwd: string, ...args: string[]) {
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    stdio: 'ignore',
  })
}

beforeEach(() => {
  vi.stubEnv('SHELL', '/bin/sh')
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-child-')))
  repoDir = join(root, 'repo')
  mkdirSync(repoDir)
  git(repoDir, 'init', '-b', 'main')
  git(repoDir, 'commit', '--allow-empty', '-m', 'init')
  stub = installCodexStub(root)
  const db = new Database(':memory:')
  seam.db = db
  for (const m of migrations) {
    db.pragma(`foreign_keys = ${m.disableForeignKeys ? 'OFF' : 'ON'}`)
    m.up(db)
  }
  db.prepare("INSERT INTO projects (id,name,created_at,updated_at) VALUES ('p1','P',1,1)").run()
  db.prepare(
    "INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES ('r1','p1','Repo',?,0,1)",
  ).run(repoDir)
  db.prepare("INSERT INTO sessions (id,repo_id,status,started_at) VALUES ('mae','r1','running',1)").run()
  db.prepare("INSERT INTO app_prefs (key,value) VALUES ('codex_command',?)").run(stub.command)
  seam.wakes.length = 0
  registerSessionIpc()
})

afterEach(async () => {
  for (const id of [...nativeSessions.keys()]) ptyManager.kill(id)
  await vi.waitFor(() => expect(nativeSessions.size).toBe(0))
  seam.db.close()
  rmSync(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function createHandoff(mode: 'plan' | 'auto-edits' | 'interactive', own = mode !== 'plan') {
  const id = crypto.randomUUID()
  const workspace = own
    ? ensureChildWorkspace({ workDir: repoDir, alias: 'impl-x', handoffId: id })
    : undefined
  return handoffStore.create({
    id,
    motherSessionId: 'mae',
    targetRepoId: 'r1',
    task: 't',
    composedPrompt: 'BRIEFING',
    mode,
    workDir: workspace?.workDir,
  })
}

// O mesmo que o session_handoff faz: spawn e vínculo no mesmo tick.
function dispatch(id: string, permissionMode: string | null) {
  const child = spawnHandoffChild({
    repoId: 'r1',
    name: 'impl-x',
    motherSessionId: 'mae',
    initialPrompt: 'KICKOFF',
    systemPromptText: 'BRIEFING',
    permissionMode,
    provider: 'codex',
    handoffId: id,
  })
  handoffStore.markRunning(id, child.id)
  return child
}

describe('filha Codex nativa', () => {
  it('nasce no app-server: briefing nas instruções, kickoff depois do ready', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    expect(child).toMatchObject({ codexNative: true, title: 'impl-x', titleSource: 'manual' })
    await nativeSessions.get(child.id)!.ready
    expect(stub.calls('thread/start')[0].params).toMatchObject({ sandbox: 'read-only' })
    expect(stub.calls('thread/start')[0].params.developerInstructions).toContain('BRIEFING')
    expect(stub.calls('turn/start').map((c) => c.params.input)).toEqual([
      [{ type: 'text', text: 'KICKOFF' }],
    ])
    expect(handoffStore.get(h.id)?.status).toBe('running')
  })

  it('edita quando o main confirma o worktree próprio do handoff', async () => {
    const h = createHandoff('auto-edits')
    const child = dispatch(h.id, 'acceptEdits')
    await nativeSessions.get(child.id)!.ready
    const [start] = stub.calls('thread/start')
    expect(start.params).toMatchObject({ sandbox: 'workspace-write' })
    expect(start.cwd).toBe(handoffStore.workDirOf(h.id))
    expect(start.cwd).not.toBe(repoDir)
  })

  it('não edita na raiz do repo, num worktree de feature, sem handoff nem no terminal', () => {
    const shared = createHandoff('auto-edits', false)
    expect(() => dispatch(shared.id, 'acceptEdits')).toThrow(/worktree próprio/)

    const own = createHandoff('auto-edits')
    seam.db
      .prepare(
        "INSERT INTO features (id,project_id,slug,title,status,doc_path,created_at,updated_at) VALUES ('f1','p1','f','F','in-progress','/x',1,1)",
      )
      .run()
    seam.db
      .prepare("INSERT INTO feature_repos (feature_id,repo_id,worktree_path) VALUES ('f1','r1',?)")
      .run(handoffStore.workDirOf(own.id))
    expect(() => dispatch(own.id, 'acceptEdits')).toThrow(/worktree próprio/)
    seam.db.prepare('DELETE FROM feature_repos').run()

    const child = {
      repoId: 'r1',
      provider: 'codex',
      handoffChild: true,
      permissionMode: 'acceptEdits',
    } as const
    expect(() => spawnSession({ ...child, codexNative: true })).toThrow(/worktree próprio/)
    expect(() => spawnSession({ ...child, handoffId: own.id })).toThrow(/worktree próprio/)
    expect(nativeSessions.size).toBe(0)
  })

  it('worktree apagado: recusa sem mudar a posse para a raiz do repo', () => {
    const h = createHandoff('auto-edits')
    const workDir = handoffStore.workDirOf(h.id)!
    rmSync(workDir, { recursive: true })
    expect(() => dispatch(h.id, 'acceptEdits')).toThrow(/worktree próprio/)
    expect(handoffStore.workDirOf(h.id)).toBe(workDir)
  })

  it.each(['thread/start', 'turn/start'])(
    'falha em %s interrompe o handoff com o motivo e avisa a mãe',
    async (method) => {
      stub.fail(method)
      const h = createHandoff('plan')
      const child = dispatch(h.id, 'plan')
      await vi.waitFor(() => expect(handoffStore.get(h.id)?.status).toBe('interrupted'))
      expect(handoffStore.get(h.id)?.error).toMatch(/Codex não iniciou/)
      expect(seam.wakes).toEqual([[h.id, 'interrupted']])
      expect(nativeCodex(child.id)).toBeUndefined()
    },
  )

  it('initialCommand continua recusado no nativo', () => {
    expect(() =>
      spawnSession({ repoId: 'r1', provider: 'codex', codexNative: true, initialCommand: '/x' }),
    ).toThrow(/terminal/)
  })
})
