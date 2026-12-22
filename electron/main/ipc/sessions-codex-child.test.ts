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
  sent: [] as unknown[],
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
  getWakeQueue: () => ({
    send: (input: unknown) => {
      seam.sent.push(input)
      return Promise.resolve({ ok: true, delivered: true })
    },
  }),
  wakeMotherFor: (...args: unknown[]) => {
    seam.wakes.push(args)
    return Promise.resolve()
  },
}))

import { registerSessionIpc, resumeChild, spawnSession } from './sessions'
import * as handoffStore from '../services/handoff-store'
import { nativeSessions, nativeCodex } from '../services/codex-native'
import { ptyManager } from '../services/pty-manager'
import { adoptSession } from '../services/handoff/adopt'
import { resumeSweptChildren } from '../services/handoff/boot-resume'
import { childLink, relinkChild } from '../services/handoff/relink'
import { messageAsleepChild } from '../services/handoff/message-asleep-child'
import { markBatonReady } from '../services/baton/readiness'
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
  seam.sent.length = 0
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

const invoke = (channel: string, ...args: unknown[]) =>
  Promise.resolve(seam.handlers.get(channel)!({}, ...(args as never[])))

async function stop(id: string) {
  ptyManager.kill(id)
  await vi.waitFor(() => expect(ptyManager.isRunning(id)).toBe(false))
}

// Filha que rodou o kickoff e cujo processo morreu (app fechado, crash).
async function interruptedChild(mode: 'plan' | 'auto-edits' = 'plan') {
  const h = createHandoff(mode)
  const child = dispatch(h.id, mode === 'plan' ? 'plan' : 'acceptEdits')
  await nativeSessions.get(child.id)!.ready
  await stop(child.id)
  expect(handoffStore.get(h.id)?.status).toBe('interrupted')
  return { id: h.id, childId: child.id }
}

const threadOf = (sessionId: string) =>
  JSON.parse(
    (
      seam.db.prepare('SELECT launch_json FROM sessions WHERE id=?').get(sessionId) as {
        launch_json: string
      }
    ).launch_json,
  ).codexThreadId as string

describe('retomada da filha Codex', () => {
  it('volta na mesma conversa com apelido, diretório, briefing e permissão', async () => {
    const { id, childId } = await interruptedChild('auto-edits')
    expect(handoffStore.get(id)?.resumable).toBe(true)
    expect(handoffStore.isResumableChild('interrupted', childId, 'display')).toBe(true)
    await expect(invoke('handoffs:is-resumable', id)).resolves.toBe(true)

    const resumed = (await invoke('handoffs:resume', id)) as { childSessionId: string }
    expect(resumed).toMatchObject({ id, status: 'running' })
    expect(resumed.childSessionId).not.toBe(childId)
    expect(handoffStore.childAlias(resumed.childSessionId)).toBe('impl-x')
    const [call] = stub.calls('thread/resume')
    expect(call.params).toMatchObject({ threadId: threadOf(childId), sandbox: 'workspace-write' })
    expect(call.params.developerInstructions).toContain('BRIEFING')
    expect(call.cwd).toBe(handoffStore.workDirOf(id))
    expect(stub.calls('turn/start').at(-1)?.params.input?.[0].text).toContain('Retome a tarefa')
  })

  it('não retoma quem nunca teve conversa', async () => {
    stub.fail('thread/start')
    const h = createHandoff('plan')
    dispatch(h.id, 'plan')
    await vi.waitFor(() => expect(handoffStore.get(h.id)?.status).toBe('interrupted'))
    expect(handoffStore.get(h.id)?.resumable).toBe(false)
    await expect(invoke('handoffs:resume', h.id)).rejects.toThrow(/indisponível/)
  })

  it('boot e aba restaurada ao mesmo tempo sobem um processo só', async () => {
    const { id, childId } = await interruptedChild()
    expect(resumeSweptChildren([id], resumeChild)).toEqual([id])
    const tab = (await invoke('sessions:resume-codex', childId, 'workspace')) as {
      id: string
      codexNative?: boolean
    }
    await vi.waitFor(() => expect(handoffStore.get(id)?.status).toBe('running'))
    expect(tab).toMatchObject({ id: handoffStore.get(id)?.childSessionId, codexNative: true })
    expect(nativeSessions.size).toBe(1)
    await nativeSessions.get(tab.id)!.ready
    expect(stub.calls('thread/resume')).toHaveLength(1)
    // Voltar não é pedido de trabalho.
    expect(stub.calls('turn/start')).toHaveLength(1)
  })

  it('falha ao retomar volta a interrompida com o motivo', async () => {
    const { id } = await interruptedChild()
    stub.fail('thread/resume')
    await expect(invoke('handoffs:resume', id)).rejects.toThrow()
    await vi.waitFor(() => expect(handoffStore.get(id)?.error).toMatch(/Codex não iniciou/))
    expect(handoffStore.get(id)).toMatchObject({ status: 'interrupted', resumable: true })
  })

  it('a que já entregou acorda sem reabrir o handoff nem receber trabalho', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    await nativeSessions.get(child.id)!.ready
    handoffStore.report(h.id, 'feito')
    await stop(child.id)
    const woken = (await invoke('handoffs:wake-child', h.id)) as { sessionId: string }
    expect(handoffStore.get(h.id)?.status).toBe('done')
    expect(stub.calls('turn/start')).toHaveLength(1)
    markBatonReady(woken.sessionId)
    await vi.waitFor(() => expect(handoffStore.get(h.id)?.childSessionId).toBe(woken.sessionId))
  })

  it('mensagem da mãe acorda a que já entregou e segue pela fila, sem esperar tela', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    await nativeSessions.get(child.id)!.ready
    handoffStore.report(h.id, 'feito')
    await stop(child.id)
    const sent = await messageAsleepChild(handoffStore.get(h.id)!, 'e o caso Y?', 'mae')
    expect(sent).toMatchObject({ childAlias: 'impl-x', delivered: true })
    expect(ptyManager.isRunning(sent.childSessionId)).toBe(true)
    expect(seam.sent).toEqual([
      {
        sessionId: sent.childSessionId,
        text: expect.stringContaining('e o caso Y?'),
        when: 'on-idle',
        fromSessionId: 'mae',
      },
    ])
    expect(handoffStore.get(h.id)?.status).toBe('done')
  })

  it('re-vincular reinicia só a viva que subiu sem a trava de filha', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    await nativeSessions.get(child.id)!.ready
    handoffStore.failIfRunning(h.id, 'x')
    expect(childLink(child.id)).toMatchObject({ state: 'relinkable', relinkRestarts: false })

    seam.db
      .prepare("UPDATE sessions SET spawn_args = json_remove(spawn_args, '$.handoffChild')")
      .run()
    expect(childLink(child.id).relinkRestarts).toBe(true)
    const relinked = await relinkChild({ sessionId: child.id })
    expect(relinked.status).toBe('running')
    expect(relinked.childSessionId).not.toBe(child.id)
    expect(handoffStore.childAlias(relinked.childSessionId)).toBe('impl-x')
    expect(stub.calls('thread/resume')).toHaveLength(1)
  })
})

describe('adoção de uma sessão Codex aberta à mão', () => {
  async function openByHand(prompt?: string) {
    const session = spawnSession({
      repoId: 'r1',
      provider: 'codex',
      codexNative: true,
      permissionMode: 'default',
      name: 'minha sessão',
      initialPrompt: prompt,
    })
    await nativeSessions.get(session.id)!.ready
    return session.id
  }
  const adopt = (sessionId: string, mode?: 'auto-edits') =>
    adoptSession({ sessionId, motherSessionId: 'mae', task: 'revisar o parser', mode })
  const handoffs = () => seam.db.prepare('SELECT id FROM handoffs').all()

  it('relança a mesma conversa como filha de leitura, com o kickoff da adoção', async () => {
    const id = await openByHand('oi')
    const adopted = await adopt(id)
    expect(ptyManager.isRunning(id)).toBe(false)
    expect(adopted.handoff).toMatchObject({
      status: 'running',
      mode: 'plan',
      childSessionId: adopted.childSessionId,
    })
    expect(handoffStore.workDirOf(adopted.handoff.id)).toBe(repoDir)
    expect(handoffStore.childAlias(adopted.childSessionId)).toBe(adopted.alias)
    expect(stub.calls('thread/resume')[0].params).toMatchObject({
      threadId: threadOf(id),
      sandbox: 'read-only',
    })
    expect(adopted.handoff.composedPrompt).toContain('handoff_ask')
    expect(adopted.handoff.composedPrompt).not.toContain('SendMessage')
    const kickoff = stub.calls('turn/start').at(-1)!.params.input![0].text
    expect(kickoff).toContain(adopted.alias)
    expect(kickoff).toContain('handoff_ask')
    expect(kickoff).not.toContain('SendMessage')
  })

  it('sem nenhum turno recusa e deixa a sessão viva', async () => {
    const id = await openByHand()
    await expect(adopt(id)).rejects.toThrow(/nenhum turno/)
    expect(ptyManager.isRunning(id)).toBe(true)
    expect(handoffs()).toEqual([])
  })

  it('edição num checkout compartilhado recusa antes de encerrar', async () => {
    const id = await openByHand('oi')
    await expect(adopt(id, 'auto-edits')).rejects.toThrow(/worktree próprio/)
    expect(ptyManager.isRunning(id)).toBe(true)
    expect(handoffs()).toEqual([])
  })
})
