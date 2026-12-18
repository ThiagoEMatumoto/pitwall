// A janela não espera o probe do scope: todo spawn passa pelo ptyManager, que
// segura a PTY enquanto o probe do boot está no ar para ela nascer no próprio
// scope (systemd-scope real, só o systemd-run e o node-pty são falsos).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { tmpdir } from 'node:os'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '0.0.0-test' },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./db', () => ({ getDb: () => ({}) }))

vi.mock('./prefs-store', () => ({
  getPref: (_key: string, fallback: unknown) => fallback,
}))

type ExecCb = (err: Error | null, stdout: string, stderr: string) => void
const execFile = vi.fn()
vi.mock('node:child_process', () => {
  const mod = { execFile: (...args: unknown[]) => execFile(...args) }
  return { ...mod, default: mod }
})

interface FakePty {
  pid: number
  cols: number
  rows: number
  write: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  kill: ReturnType<typeof vi.fn>
  onData: (cb: (d: string) => void) => void
  onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => void
  exit: (code: number) => void
}
const spawned: Array<{
  command: string
  args: string[]
  cols: number
  rows: number
  pty: FakePty
}> = []
vi.mock('node-pty', () => ({
  spawn: (command: string, args: string[], opts: { cols: number; rows: number }) => {
    const pty: FakePty = {
      pid: 4242,
      cols: opts.cols,
      rows: opts.rows,
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      onData: () => {},
      onExit: (cb) => {
        pty.exit = (exitCode) => cb({ exitCode })
      },
      exit: () => {},
    }
    spawned.push({ command, args, cols: opts.cols, rows: opts.rows, pty })
    return pty
  },
}))

import { ptyManager } from './pty-manager'
import { ptyStatusFor, sessionActivityService } from './session-activity'
import { resetScopeProbeForTests, startBootScopeProbe } from './systemd-scope'

let answerProbe: ((err: Error | null) => void) | null = null
const originalPlatform = process.platform
const originalRuntime = process.env.XDG_RUNTIME_DIR

beforeEach(() => {
  resetScopeProbeForTests()
  spawned.length = 0
  answerProbe = null
  execFile
    .mockReset()
    .mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: ExecCb) => {
      answerProbe = (err) => cb(err, '', '')
    })
  Object.defineProperty(process, 'platform', { value: 'linux' })
  process.env.XDG_RUNTIME_DIR = '/run/user/1000'
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  sessionActivityService.closeAll()
  ptyManager.killAll()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  if (originalRuntime === undefined) delete process.env.XDG_RUNTIME_DIR
  else process.env.XDG_RUNTIME_DIR = originalRuntime
})

const opts = (sessionId: string) => ({ sessionId, command: 'claude', args: ['--x'], cwd: tmpdir() })
const flush = () => new Promise((r) => setImmediate(r))

describe('spawn com o probe do boot no ar', () => {
  it('espera o probe e nasce no scope quando ele responde disponível', async () => {
    void startBootScopeProbe()
    ptyManager.spawn(opts('s1'))
    expect(spawned).toHaveLength(0)
    expect(ptyManager.isRunning('s1')).toBe(true)

    answerProbe!(null)
    await flush()
    expect(spawned).toHaveLength(1)
    expect(spawned[0].command).toBe('systemd-run')
    expect(spawned[0].args).toContain('claude')
    expect(ptyManager.scopeUnitFor('s1')).not.toBeNull()
  })

  it('probe falho: nasce direto, sem scope', async () => {
    void startBootScopeProbe()
    ptyManager.spawn(opts('s2'))
    answerProbe!(new Error('Failed to connect to bus'))
    await flush()
    expect(spawned).toHaveLength(1)
    expect(spawned[0].command).toBe('claude')
  })

  it('escrita e resize feitos na espera chegam à PTY', async () => {
    void startBootScopeProbe()
    ptyManager.spawn(opts('s3'))
    ptyManager.resize('s3', 120, 40)
    ptyManager.write('s3', 'oi')
    answerProbe!(null)
    await flush()
    expect(spawned[0]).toMatchObject({ cols: 120, rows: 40 })
    expect(spawned[0].pty.write).toHaveBeenCalledWith('oi')
  })

  it('kill na espera cancela o spawn e avisa a saída', async () => {
    const exits: string[] = []
    const onExit = (e: { sessionId: string }) => exits.push(e.sessionId)
    ptyManager.on('exit', onExit)
    void startBootScopeProbe()
    ptyManager.spawn(opts('s4'))
    ptyManager.kill('s4')
    expect(ptyManager.isRunning('s4')).toBe(false)
    answerProbe!(null)
    await flush()
    ptyManager.off('exit', onExit)
    expect(spawned).toHaveLength(0)
    expect(exits).toEqual(['s4'])
  })

  it('killAll no quit avisa a saída das pendentes', async () => {
    const exits: string[] = []
    const onExit = (e: { sessionId: string }) => exits.push(e.sessionId)
    ptyManager.on('exit', onExit)
    void startBootScopeProbe()
    ptyManager.spawn(opts('s7'))
    ptyManager.killAll()
    await flush()
    ptyManager.off('exit', onExit)
    expect(exits).toEqual(['s7'])
    expect(ptyManager.isRunning('s7')).toBe(false)
  })

  it('sessão sem transcript nativo (Codex) segue no tracking na espera e só sai no exit real', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    void startBootScopeProbe()
    ptyManager.spawn({ ...opts('codex'), sampleActivity: true })
    sessionActivityService.trackPty('codex')

    expect(ptyStatusFor('codex')).toBe('starting')
    vi.advanceTimersByTime(1_000)
    expect(sessionActivityService.isPtyTracked('codex')).toBe(true)

    answerProbe!(new Error('Failed to connect to bus'))
    await flush()
    expect(spawned).toHaveLength(1)
    vi.advanceTimersByTime(1_000)
    expect(ptyStatusFor('codex')).not.toBe('ended')
    expect(sessionActivityService.isPtyTracked('codex')).toBe(true)

    spawned[0].pty.exit(0)
    expect(ptyStatusFor('codex')).toBe('ended')
    vi.advanceTimersByTime(500)
    expect(sessionActivityService.isPtyTracked('codex')).toBe(false)
  })

  it('a mesma sessão não spawna duas vezes na espera', () => {
    void startBootScopeProbe()
    ptyManager.spawn(opts('s5'))
    expect(() => ptyManager.spawn(opts('s5'))).toThrow(/already running/)
  })

  it('sem probe do boot no ar, o spawn segue síncrono', () => {
    ptyManager.spawn(opts('s6'))
    expect(spawned).toHaveLength(1)
    expect(spawned[0].command).toBe('claude')
  })
})
