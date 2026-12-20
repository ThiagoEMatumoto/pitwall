import { nativeCodex, nativeSessions } from './codex-native'
import { spawn, IPty } from 'node-pty'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { nextPtySample, type PtySample } from './providers/pty-status'
import {
  bootScopeProbePending,
  bootScopeProbeSettled,
  reportScopeFailure,
  scopeUnitName,
  scopeWrapEnabled,
  stopScopeUnit,
  sessionMemoryLimits,
  wrapInScope,
} from './systemd-scope'
import type { ScopeExecEvent } from './scope-oom-watch'

export interface SpawnOptions {
  sessionId: string
  command: string
  args?: string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  cols?: number
  rows?: number
  // Status pela própria tela (provider sem índice nativo, o Codex): só quem pede
  // paga o hash do tail por chunk.
  sampleActivity?: boolean
}

export interface PtyDataEvent {
  sessionId: string
  data: string
}

export interface PtyExitEvent {
  sessionId: string
  exitCode: number
  signal: number | null
}

// Tamanho da PTY: quem espelha a tela fora do renderer (tui-menu-watch) precisa
// dele desde o spawn — sem pane montada ninguém mais redimensiona.
export interface PtySizeEvent {
  sessionId: string
  cols: number
  rows: number
}

interface PtyEvents {
  'native-ready': (e: { sessionId: string; prior: string[] }) => void
  spawn: (e: PtySizeEvent) => void
  resize: (e: PtySizeEvent) => void
  data: (e: PtyDataEvent) => void
  exit: (e: PtyExitEvent) => void
  // O pid virou o comando dentro do scope (só com teto de memória): quem observa
  // o cgroup começa daqui.
  'scope-exec': (e: ScopeExecEvent) => void
}

class TypedEmitter extends EventEmitter {
  override on<K extends keyof PtyEvents>(event: K, listener: PtyEvents[K]): this {
    return super.on(event, listener)
  }
  override emit<K extends keyof PtyEvents>(event: K, ...args: Parameters<PtyEvents[K]>): boolean {
    return super.emit(event, ...args)
  }
  override off<K extends keyof PtyEvents>(event: K, listener: PtyEvents[K]): this {
    return super.off(event, listener)
  }
}

const BACKLOG_CAP = 256 * 1024
// Janela em que a saída é tratada como eco/reflow de input do app.
const INPUT_ECHO_MS = 300
// Até o pid deixar de ser o systemd-run, uma saída é falha do wrapper (bus caiu,
// unit duplicada), não do comando. O teto cobre o timeout de 25s do D-Bus.
const SCOPE_EXEC_POLL_MS = 25
const SCOPE_EXEC_WATCH_MAX_MS = 30_000
// Depois do SIGHUP no pid da PTY, o que sobrou no scope (MCPs, processos em
// background) é parado junto.
const SCOPE_STOP_GRACE_MS = 3_000

// Sessão pedida com o probe do boot no ar: a PTY nasce quando ele responde.
interface PendingSpawn {
  opts: SpawnOptions
  writes: string[]
}

function procComm(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/comm`, 'utf8').trim()
  } catch {
    return null
  }
}

class PtyManager extends TypedEmitter {
  private ptys = new Map<string, IPty>()
  // Histórico de saída por sessão desde o spawn, para replay quando o renderer
  // anexa depois do processo já ter emitido bytes (banner inicial do claude).
  private backlog = new Map<string, string>()
  // Último byte e assinatura do tail visível: o status de quem não tem índice
  // nativo (Codex). Só para PTY spawnada com sampleActivity.
  private samples = new Map<string, PtySample>()
  // Última escrita/resize vinda do app: o eco da tecla e o reflow que vêm logo
  // depois não são o agente trabalhando.
  private lastInputAt = new Map<string, number>()
  // Último I/O de qualquer lado (saída do processo, escrita ou resize do app),
  // para TODA PTY: a hibernação por ociosidade só considera quem está parado.
  private lastIoAt = new Map<string, number>()
  // Unit .scope de cada sessão spawnada via systemd-run.
  private scopeUnits = new Map<string, string>()
  // Sessões com teto que já fizeram exec: quem passa a observar depois (watcher
  // recriado, ligado após o restore) as readota por aqui.
  private scopeExecs = new Map<string, ScopeExecEvent>()
  // Saída pedida pelo app não é falha do systemd-run.
  private killed = new WeakSet<IPty>()
  // A janela não espera o probe do scope: quem pede sessão com ele no ar (restore,
  // filhas, MCP, clique do usuário) espera aqui, contando como rodando, para nascer
  // no próprio scope. Escrita e resize da espera chegam à PTY quando ela nasce.
  private pending = new Map<string, PendingSpawn>()

  spawn(opts: SpawnOptions): void {
    if (this.isRunning(opts.sessionId)) {
      throw new Error(`session ${opts.sessionId} already running`)
    }

    if (!existsSync(opts.cwd) || !statSync(opts.cwd).isDirectory()) {
      throw new Error(`cwd does not exist or is not a directory: ${opts.cwd}`)
    }

    if (!bootScopeProbePending()) {
      this.spawnPty(opts, scopeWrapEnabled())
      return
    }
    const entry: PendingSpawn = { opts: { ...opts }, writes: [] }
    this.pending.set(opts.sessionId, entry)
    void bootScopeProbeSettled().then(() => this.spawnPending(entry))
  }

  private spawnPending(entry: PendingSpawn): void {
    const { sessionId } = entry.opts
    if (this.pending.get(sessionId) !== entry) return
    this.pending.delete(sessionId)
    try {
      this.spawnPty(entry.opts, scopeWrapEnabled())
    } catch (err) {
      // Sem chamador para receber o throw: a sessão sai como uma PTY que morreu.
      console.error(`[pty] spawn de ${sessionId} depois do probe falhou:`, err)
      this.emit('exit', { sessionId, exitCode: 1, signal: null })
      return
    }
    for (const data of entry.writes) this.write(sessionId, data)
  }

  private spawnPty(opts: SpawnOptions, inScope: boolean): void {
    const cols = opts.cols ?? 80
    const rows = opts.rows ?? 24
    const unit = inScope ? scopeUnitName(opts.sessionId) : null
    const memory = unit ? sessionMemoryLimits() : null
    const target = unit
      ? wrapInScope(opts.command, opts.args ?? [], unit, memory)
      : { command: opts.command, args: opts.args ?? [] }
    const pty = spawn(target.command, target.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: opts.cwd,
      env: {
        ...process.env,
        FORCE_COLOR: '1',
        TERM: 'xterm-256color',
        ...(opts.env ?? {}),
      },
    })

    this.ptys.set(opts.sessionId, pty)
    if (unit) this.scopeUnits.set(opts.sessionId, unit)
    else this.scopeUnits.delete(opts.sessionId)
    if (!this.backlog.has(opts.sessionId)) this.backlog.set(opts.sessionId, '')
    this.lastIoAt.set(opts.sessionId, Date.now())
    if (opts.sampleActivity) {
      this.samples.set(opts.sessionId, { lastByteAt: null, tailHash: null, hashChangedAt: null })
    }
    this.emit('spawn', { sessionId: opts.sessionId, cols, rows })

    const deliver = (data: string): void => {
      const prev = this.backlog.get(opts.sessionId) ?? ''
      const next = prev + data
      const capped = next.length > BACKLOG_CAP ? next.slice(next.length - BACKLOG_CAP) : next
      this.backlog.set(opts.sessionId, capped)
      this.lastIoAt.set(opts.sessionId, Date.now())
      const sample = this.samples.get(opts.sessionId)
      if (sample) {
        const now = Date.now()
        const echo = now - (this.lastInputAt.get(opts.sessionId) ?? -Infinity) < INPUT_ECHO_MS
        this.samples.set(opts.sessionId, nextPtySample(sample, capped, now, { echo }))
      }
      this.emit('data', { sessionId: opts.sessionId, data })
    }

    // Até o exec, a saída é do systemd-run: segurada, para o erro dele não virar o
    // "primeiro data" que arma a injeção do comando inicial (sessions.ts) nem
    // aparecer no terminal quando o spawn cai para o direto.
    let held: string[] = []
    // O que o pid escreveu antes do exec: decide se a saída foi falha do wrapper.
    let preExec = ''
    const flushHeld = (): void => {
      const chunks = held
      held = []
      for (const c of chunks) deliver(c)
    }
    const execWatch = unit
      ? this.watchScopeExec(pty.pid, (execSeen) => {
          flushHeld()
          if (execSeen && memory && this.ptys.get(opts.sessionId) === pty) {
            // memoryLimitsFromGB sempre devolve o teto em G.
            const maxGB = Number.parseFloat(memory.max)
            const exec = { sessionId: opts.sessionId, pid: pty.pid, maxGB }
            this.scopeExecs.set(opts.sessionId, exec)
            this.emit('scope-exec', exec)
          }
        })
      : null

    pty.onData((data) => {
      if (execWatch && !execWatch.execSeen() && preExec.length < 4096) preExec += data
      if (execWatch && !execWatch.released()) held.push(data)
      else deliver(data)
    })

    pty.onExit(({ exitCode, signal }) => {
      execWatch?.stop()
      const current = this.ptys.get(opts.sessionId)
      if (current && current !== pty) return
      if (
        current &&
        execWatch &&
        !execWatch.execSeen() &&
        exitCode === 1 &&
        /Failed to /.test(preExec) &&
        !this.killed.has(pty)
      ) {
        // O systemd-run morreu sem virar o comando: refaz direto, uma vez, no
        // tamanho atual (pode ter havido resize no meio).
        reportScopeFailure(preExec.trim().split('\n')[0] ?? `exit ${exitCode}`)
        this.ptys.delete(opts.sessionId)
        this.spawnPty({ ...opts, cols: pty.cols, rows: pty.rows }, false)
        return
      }
      flushHeld()
      this.ptys.delete(opts.sessionId)
      this.scopeUnits.delete(opts.sessionId)
      this.scopeExecs.delete(opts.sessionId)
      this.samples.delete(opts.sessionId)
      this.lastInputAt.delete(opts.sessionId)
      this.lastIoAt.delete(opts.sessionId)
      this.emit('exit', { sessionId: opts.sessionId, exitCode, signal: signal ?? null })
    })
  }

  // execSeen = o pid foi visto como outro processo que não o systemd-run nem o
  // fork do próprio app antes do exec (mesmo comm do pai). released = a saída
  // segurada já foi liberada: no exec ou, sem ele, no teto.
  private watchScopeExec(
    pid: number,
    onRelease: (execSeen: boolean) => void,
  ): { execSeen: () => boolean; released: () => boolean; stop: () => void } {
    const ownComm = procComm(process.pid)
    let execSeen = false
    let released = false
    const startedAt = Date.now()
    const timer = setInterval(() => {
      const comm = procComm(pid)
      execSeen = comm !== null && comm !== 'systemd-run' && comm !== ownComm
      // No teto, para de segurar a saída: um terminal mudo é pior que um fallback perdido.
      if (execSeen || Date.now() - startedAt > SCOPE_EXEC_WATCH_MAX_MS) {
        released = true
        clearInterval(timer)
        onRelease(execSeen)
      }
    }, SCOPE_EXEC_POLL_MS)
    timer.unref?.()
    return {
      execSeen: () => execSeen,
      released: () => released,
      stop: () => clearInterval(timer),
    }
  }

  scopedSessions(): ScopeExecEvent[] {
    return [...this.scopeExecs.values()].filter((e) => this.ptys.has(e.sessionId))
  }

  scopeUnitFor(sessionId: string): string | null {
    return this.scopeUnits.get(sessionId) ?? null
  }

  // null = PTY desconhecida (nunca spawnada aqui ou já encerrada).
  getActivitySample(sessionId: string): PtySample | null {
    return this.samples.get(sessionId) ?? null
  }

  // null = PTY desconhecida (nunca spawnada aqui ou já encerrada).
  getLastIoAt(sessionId: string): number | null {
    return nativeCodex(sessionId)?.state.activityAt ?? this.lastIoAt.get(sessionId) ?? null
  }

  getBacklog(sessionId: string): string {
    return this.backlog.get(sessionId) ?? ''
  }

  write(sessionId: string, data: string): void {
    const pending = this.pending.get(sessionId)
    if (pending) {
      pending.writes.push(data)
      return
    }
    const pty = this.ptys.get(sessionId)
    if (!pty) throw new Error(`session ${sessionId} not running`)
    if (this.samples.has(sessionId)) this.lastInputAt.set(sessionId, Date.now())
    this.lastIoAt.set(sessionId, Date.now())
    pty.write(data)
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const pending = this.pending.get(sessionId)
    if (pending) {
      pending.opts = { ...pending.opts, cols, rows }
      return
    }
    const pty = this.ptys.get(sessionId)
    if (!pty) return
    if (this.samples.has(sessionId)) this.lastInputAt.set(sessionId, Date.now())
    this.lastIoAt.set(sessionId, Date.now())
    pty.resize(cols, rows)
    this.emit('resize', { sessionId, cols, rows })
  }

  kill(sessionId: string): void {
    nativeCodex(sessionId)?.close()
    if (this.pending.delete(sessionId)) {
      // Como a saída de uma PTY morta, chega depois do kill.
      queueMicrotask(() => this.emit('exit', { sessionId, exitCode: 0, signal: null }))
      return
    }
    const pty = this.ptys.get(sessionId)
    if (!pty) return
    this.killed.add(pty)
    pty.kill()
    const unit = this.scopeUnits.get(sessionId)
    if (unit) setTimeout(() => stopScopeUnit(unit), SCOPE_STOP_GRACE_MS).unref?.()
    this.backlog.delete(sessionId)
    this.samples.delete(sessionId)
    this.lastInputAt.delete(sessionId)
    this.lastIoAt.delete(sessionId)
  }

  killAll(): void {
    for (const { client } of nativeSessions.values()) client.close()
    for (const pty of this.ptys.values()) {
      this.killed.add(pty)
      pty.kill()
    }
    // Quit: só o SIGHUP, como antes; um stop agora mandaria SIGTERM junto e
    // poderia cortar o flush do transcript.
    this.scopeUnits.clear()
    // A pendente sai como a morta pelo kill: quem marca a linha encerrada ouve o exit.
    for (const sessionId of this.pending.keys()) {
      queueMicrotask(() => this.emit('exit', { sessionId, exitCode: 0, signal: null }))
    }
    this.pending.clear()
    this.ptys.clear()
    this.backlog.clear()
    this.samples.clear()
    this.lastInputAt.clear()
    this.lastIoAt.clear()
  }

  // Pedida com o probe do boot no ar: roda, mas a PTY ainda não nasceu.
  isPending(sessionId: string): boolean {
    return this.pending.has(sessionId)
  }

  isRunning(sessionId: string): boolean {
    return nativeSessions.has(sessionId) || this.ptys.has(sessionId) || this.pending.has(sessionId)
  }

  runningIds(): string[] {
    return [...this.ptys.keys(), ...this.pending.keys(), ...nativeSessions.keys()]
  }

  // pid da PTY. No Linux é o próprio claude (o wrapper faz exec); no Windows é o
  // shell que o lançou, e por isso não casa com o pid de ~/.claude/sessions.
  getPid(sessionId: string): number | null {
    return nativeCodex(sessionId)?.pid ?? this.ptys.get(sessionId)?.pid ?? null
  }

  sessionIdByPid(pid: number): string | null {
    for (const [id, { client }] of nativeSessions) if (client.pid === pid) return id
    for (const [sessionId, pty] of this.ptys) if (pty.pid === pid) return sessionId
    return null
  }
}

export const ptyManager = new PtyManager()
