import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { stripUnsafeDisplay } from '../../../shared/tui/permission-request'
import { handoffEffort, type Complexity } from './codex-routing'
import { codexCommandPolicy, codexPushRefs, codexShellScript } from './codex-approval-policy'
import { pushRisk } from './codex-push-guard'
import { hookRisk, readHookSetup, type HookSetup } from './codex-hooks-guard'
import type { CodexMessage } from '../../../shared/codex-chat'
import type {
  CodexNativeState,
  CodexNativeMessage,
  CodexModel,
  CodexApproval,
} from '../../../shared/codex-native'

type Options = {
  version?: string
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  onExit: (exitCode: number) => void
  onChange: () => void
  onThread: (threadId: string) => void
  beforeSend?: (threadId: string) => void
  redact: (text: string) => string
  // Handoff child: requests matching these rules are refused without asking.
  denylist?: readonly string[]
}
type StartOptions = {
  threadId?: string
  model?: string
  effort?: string
  complexity?: Complexity
  requireCatalogModel?: boolean
  sandbox: 'workspace-write' | 'read-only'
  developerInstructions?: string
}
type JsonObject = Record<string, unknown>
type RequestId = number | string
type Pending = {
  resolve: (result: JsonObject) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}
type Approval = { requestId: RequestId; itemId: string; view: CodexApproval }

const MAX_FRAME = 16 * 1024 * 1024
const MAX_MESSAGES = 100
const MAX_TEXT = 16_000
const MAX_APPROVAL = 32_000
const MAX_PENDING = 32
const ERROR = 'Falha na comunicação com o Codex.'
const CLOSED = 'A conexão com o Codex foi encerrada.'
const isId = (id: unknown): id is RequestId => typeof id === 'string' || Number.isSafeInteger(id)
function object(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {}
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function sameDirectory(a: unknown, b: string): boolean {
  if (a === b) return true
  if (typeof a !== 'string' || !a) return false
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return false
  }
}

function isInside(path: string, root: string): boolean {
  try {
    const base = realpathSync(root)
    const real = realpathSync(path)
    return real === base || real.startsWith(base.endsWith(sep) ? base : base + sep)
  } catch {
    return false
  }
}

function message(item: JsonObject): CodexMessage | null {
  if (item.type === 'agentMessage') {
    if (
      item.phase != null &&
      !['commentary', 'partial_answer', 'final_answer'].includes(string(item.phase))
    )
      return null
    return { role: 'assistant', text: string(item.text) }
  }
  if (item.type !== 'userMessage') return null
  const text = list(item.content)
    .map(object)
    .filter((part) => part.type === 'text')
    .map((part) => string(part.text))
    .filter(
      (text) =>
        !/^\s*(?:# AGENTS\.md instructions\b|<(?:environment_context|permissions_instructions|skills_instructions|turn_aborted|system-reminder|developer_instructions|subagent_notification|user_instructions)\b)/i.test(
          text,
        ),
    )
    .join('\n')
  return { role: 'user', text }
}

// Only projected data crosses IPC. Wire IDs are scoped to this process, not UI actions.
export class CodexNativeClient {
  private readonly child
  private readonly calls = new Map<number, Pending>()
  private readonly approvals = new Map<string, Approval>()
  // Safe commands whose git hooks are still being checked.
  private readonly checking = new Map<RequestId, string>()
  private readonly items = new Map<string, JsonObject>()
  private readonly messages = new Map<string, CodexNativeMessage>()
  private readonly streams = new Map<string, string>()
  private sequence = 0
  private handshake?: Promise<void>
  private threadId?: string
  private turnId?: string
  private effort?: string
  private sandbox?: StartOptions['sandbox']
  private hookSetup: Promise<HookSetup | null> = Promise.resolve(null)
  private starting = false
  private sending = false
  private interrupting = false
  private interrupted = false
  private closed = false
  readonly pid: number | undefined
  readonly state: CodexNativeState = {
    status: 'starting',
    model: null,
    messages: [],
    approvals: [],
    error: null,
    activityAt: Date.now(),
  }

  constructor(private readonly opts: Options) {
    const { command, args, cwd, env } = opts
    this.child = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
    this.pid = this.child.pid
    this.child.once('error', () => {
      this.state.error = CLOSED
      this.shutdown()
    })
    this.child.once('close', (code) => this.finish(code ?? (this.closed ? 0 : 1)))
    this.child.stdin.on('error', () => this.close())
    void this.read().catch(() => {
      if (!this.closed) {
        this.state.error = ERROR
        this.close()
      }
    })
  }

  get turnInterrupted(): boolean {
    return this.interrupted
  }

  private update() {
    this.state.activityAt = Date.now()
    this.state.approvals = Array.from(this.approvals.values(), (a) => a.view)
    this.state.status = this.closed
      ? 'ended'
      : this.approvals.size
        ? 'waiting'
        : this.turnId || this.sending
          ? 'working'
          : this.threadId
            ? 'idle'
            : 'starting'
    this.opts.onChange()
  }

  private clearTurn() {
    this.turnId = undefined
    this.interrupting = false
    this.approvals.clear()
    this.checking.clear()
    this.items.clear()
    this.streams.clear()
  }

  private shutdown() {
    if (this.closed) return
    this.closed = true
    for (const call of this.calls.values()) {
      clearTimeout(call.timer)
      call.reject(new Error(CLOSED))
    }
    this.calls.clear()
    this.clearTurn()
    this.update()
  }

  private finish(code: number) {
    if (!this.closed) {
      this.state.error = CLOSED
      this.shutdown()
    }
    this.opts.onExit(code)
  }

  close() {
    if (this.closed) return
    this.shutdown()
    this.child.stdin.end()
    this.child.kill()
    const timer = setTimeout(() => {
      if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL')
    }, 2000)
    timer.unref()
    this.child.once('close', () => clearTimeout(timer))
  }

  private write(data: JsonObject) {
    if (this.closed || !this.child.stdin.writable) throw new Error(CLOSED)
    const frame = JSON.stringify(data) + '\n'
    if (frame.length + this.child.stdin.writableLength > MAX_FRAME) throw new Error(ERROR)
    this.child.stdin.write(frame)
  }

  private call(method: string, params: JsonObject, optionalLookup = false): Promise<JsonObject> {
    if (this.calls.size >= MAX_PENDING) throw new Error(ERROR)
    const id = ++this.sequence
    this.write({ id, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.calls.delete(id)
          reject(new Error('O Codex demorou demais para responder.'))
          // A timed-out turn/start might have executed. Do not blindly retry it.
          if (!optionalLookup) this.close()
        },
        optionalLookup ? 2_000 : 30_000,
      )
      this.calls.set(id, { resolve, reject, timer })
    })
  }

  private async read() {
    this.child.stdout.setEncoding('utf8')
    let tail = ''
    for await (const chunk of this.child.stdout) {
      const lines = (tail + chunk).split('\n')
      tail = lines.pop()!
      if (tail.length > MAX_FRAME) throw new Error(ERROR)
      for (const line of lines) {
        if (this.closed) return
        if (line.length > MAX_FRAME) throw new Error(ERROR)
        if (!line.trim()) continue
        const frame = object(JSON.parse(line))
        if (typeof frame.method === 'string') {
          const params = object(frame.params)
          if (isId(frame.id)) this.request(frame.id, frame.method, params)
          else this.event(frame.method, params)
        } else if (typeof frame.id === 'number') {
          const pending = this.calls.get(frame.id)
          if (!pending) continue
          this.calls.delete(frame.id)
          clearTimeout(pending.timer)
          if (frame.error || !frame.result) pending.reject(new Error(ERROR))
          else pending.resolve(object(frame.result))
          // Install thread/turn IDs before processing events in this same chunk.
          await Promise.resolve()
        }
      }
    }
  }

  private initialize() {
    return (this.handshake ??= this.call('initialize', {
      clientInfo: {
        name: this.opts.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE || 'pitwall',
        title: 'Pitwall',
        version: this.opts.version ?? '0.0.0',
      },
    }).then(() => this.write({ method: 'initialized' })))
  }

  async models(optionalLookup = false): Promise<CodexModel[]> {
    await this.initialize()
    const models: CodexModel[] = []
    let cursor: string | undefined
    for (let page = 0; page < 5; page++) {
      const result = await this.call('model/list', { cursor, limit: 100 }, optionalLookup)
      for (const entry of list(result.data).slice(0, 100)) {
        const model = object(entry)
        const id = string(model.model) || string(model.id)
        if (!id || model.hidden || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id)) continue
        const efforts = list(model.supportedReasoningEfforts)
          .slice(0, 20)
          .map((v) => string(object(v).reasoningEffort))
          .filter((effort) => /^[a-z][a-z0-9_-]{0,31}$/.test(effort))
        models.push({
          id,
          name: this.opts.redact(string(model.displayName) || id),
          efforts,
          defaultEffort: string(model.defaultReasoningEffort),
        })
      }
      cursor = string(result.nextCursor)
      if (!cursor || optionalLookup) break
    }
    return models
  }

  async start(options: StartOptions): Promise<void> {
    if (this.starting || this.threadId) throw new Error('O Codex já foi iniciado.')
    this.starting = true
    try {
      await this.initialize()
      const { threadId, model, sandbox, developerInstructions, effort } = options
      // Finish the optional lookup before opening the thread. Events can follow
      // the start/resume response in the very same chunk.
      let catalog: CodexModel[] = []
      if (options.requireCatalogModel) {
        catalog = await this.models()
        if (!catalog.some((entry) => entry.id === model)) {
          throw new Error('O modelo escolhido para a filha não está disponível no Codex.')
        }
      } else if (!effort && options.complexity) {
        catalog = await this.models(true).catch(() => [])
      }
      const result = await this.call(threadId ? 'thread/resume' : 'thread/start', {
        threadId,
        model,
        sandbox,
        developerInstructions,
        cwd: this.opts.cwd,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
      })
      const thread = object(result.thread)
      const id = string(thread.id)
      if (!id || (threadId && id !== threadId))
        throw new Error('O Codex retornou uma conversa inesperada.')
      for (const cwd of [result.cwd, thread.cwd]) {
        if (cwd != null && !sameDirectory(cwd, this.opts.cwd)) {
          throw new Error('A pasta da conversa não corresponde ao projeto aberto.')
        }
      }
      const policy = object(result.sandbox).type
      if (
        (policy != null && policy !== (sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite')) ||
        (result.approvalsReviewer != null && result.approvalsReviewer !== 'user') ||
        (result.approvalPolicy != null && result.approvalPolicy !== 'on-request')
      ) {
        throw new Error('O Codex não confirmou as permissões solicitadas.')
      }
      const actualModel = string(result.model) || model
      if (options.requireCatalogModel && actualModel !== model) {
        throw new Error('O Codex retornou outro modelo para a filha.')
      }
      const match = catalog.find((candidate) => candidate.id === actualModel)
      this.threadId = id
      this.effort =
        effort ??
        (match && options.complexity ? handoffEffort(options.complexity, match.efforts) : undefined)
      this.sandbox = sandbox
      // Before the first turn: later the session could have moved the hooks.
      this.hookSetup = readHookSetup(this.opts.cwd, this.opts.env)
      this.state.model = this.opts.redact(string(result.model) || model || '').slice(0, 128) || null
      for (const turn of list(thread.turns).slice(-MAX_MESSAGES).map(object)) {
        this.interrupted = turn.status === 'interrupted'
        const turnId = string(turn.id)
        for (const item of list(turn.items).map(object)) this.append(turnId, item)
        if (turn.status === 'inProgress') this.turnId = turnId
      }
      this.opts.onThread(id)
      this.update()
    } finally {
      this.starting = false
    }
  }

  async send(text: string): Promise<void> {
    if (!this.threadId || this.closed) throw new Error(CLOSED)
    if (this.turnId || this.sending) throw new Error('Aguarde o fim do turno do Codex.')
    if (!text.trim()) throw new Error('Escreva uma mensagem.')
    this.opts.beforeSend?.(this.threadId)
    this.sending = true
    this.interrupted = false
    this.state.error = null
    this.update()
    try {
      const result = await this.call('turn/start', {
        threadId: this.threadId,
        input: [{ type: 'text', text }],
        effort: this.effort,
      })
      const turn = object(result.turn)
      const id = string(turn.id)
      if (!id) throw new Error(ERROR)
      if (turn.status === 'failed') throw new Error('O Codex não iniciou o turno.')
      this.interrupted = turn.status === 'interrupted'
      if (turn.status !== 'completed' && turn.status !== 'interrupted') this.turnId = id
      for (const item of list(turn.items).map(object)) this.append(id, item)
    } catch (err) {
      this.state.error = ERROR
      throw err
    } finally {
      this.sending = false
      this.update()
    }
  }

  async interrupt(): Promise<void> {
    if (!this.turnId || this.interrupting)
      throw new Error('Não há turno do Codex para interromper.')
    this.interrupting = true
    const turnId = this.turnId
    try {
      await this.call('turn/interrupt', { threadId: this.threadId, turnId })
      if (this.turnId === turnId) {
        this.approvals.clear()
        this.checking.clear()
        this.update()
      }
    } catch (err) {
      if (this.turnId === turnId) this.interrupting = false
      throw err
    }
  }

  private append(turnId: string, item: JsonObject) {
    const msg = message(item)
    if (!msg || !msg.text || !string(item.id)) return
    this.record(turnId + ':' + item.id, msg)
  }

  private record(key: string, msg: CodexNativeMessage) {
    this.messages.set(key, { role: msg.role, text: this.opts.redact(msg.text).slice(0, MAX_TEXT) })
    if (this.messages.size > MAX_MESSAGES) this.messages.delete(this.messages.keys().next().value!)
    this.state.messages = Array.from(this.messages.values())
  }

  private event(method: string, p: JsonObject) {
    if (!this.threadId || p.threadId !== this.threadId) return
    if (method === 'serverRequest/resolved') {
      for (const [id, req] of this.approvals) {
        if (req.requestId === p.requestId) this.approvals.delete(id)
      }
      if (isId(p.requestId)) this.checking.delete(p.requestId)
      this.update()
      return
    }
    const turnId = this.turnId
    if (!turnId) return
    if (method === 'turn/completed') {
      const turn = object(p.turn)
      if (turn.id !== turnId) return
      for (const item of list(turn.items).map(object)) this.append(turnId, item)
      if (turn.status === 'failed') this.state.error = 'O Codex não conseguiu concluir o turno.'
      this.interrupted = this.interrupting || turn.status === 'interrupted'
      this.clearTurn()
      this.update()
      return
    }
    if (p.turnId !== turnId) return
    switch (method) {
      case 'item/started':
      case 'item/completed': {
        const item = object(p.item)
        const itemId = string(item.id)
        if (!itemId) return
        if (method === 'item/started') {
          if (item.type === 'commandExecution' || item.type === 'fileChange') {
            if (this.items.size < MAX_PENDING) this.items.set(itemId, item)
          }
          if (item.type === 'agentMessage' && message(item) && this.streams.size < MAX_PENDING)
            this.streams.set(itemId, string(item.text).slice(0, MAX_TEXT))
        } else {
          this.items.delete(itemId)
          this.streams.delete(itemId)
          for (const [id, req] of this.approvals) {
            if (req.itemId === itemId) this.approvals.delete(id)
          }
          for (const [id, checked] of this.checking) {
            if (checked === itemId) this.checking.delete(id)
          }
        }
        this.append(turnId, item)
        break
      }
      case 'item/agentMessage/delta': {
        const id = string(p.itemId)
        const previous = this.streams.get(id)
        if (previous === undefined || previous.length >= MAX_TEXT) return
        const text = (previous + string(p.delta)).slice(0, MAX_TEXT)
        this.streams.set(id, text)
        this.append(turnId, { type: 'agentMessage', id, text })
        break
      }
      case 'thread/tokenUsage/updated': {
        const usage = object(p.tokenUsage)
        const total = tokenCount(object(usage.total).totalTokens)
        const output = tokenCount(object(usage.total).outputTokens)
        const context = tokenCount(object(usage.last).totalTokens)
        if (total === null || output === null || context === null) return
        this.state.usage = { total, output, context, limit: tokenCount(usage.modelContextWindow) }
        break
      }
      case 'model/rerouted':
        if (string(p.toModel) && string(p.toModel) !== this.state.model) this.effort = undefined
        this.state.model = this.opts.redact(string(p.toModel)).slice(0, 128) || this.state.model
        break
      case 'error':
        if (!p.willRetry) this.state.error = 'O Codex relatou um erro neste turno.'
        break
      default:
        return
    }
    this.update()
  }

  private request(requestId: RequestId, method: string, p: JsonObject) {
    const command = method === 'item/commandExecution/requestApproval'
    if (!command && method !== 'item/fileChange/requestApproval') {
      this.write({ id: requestId, error: { code: -32601, message: 'Unsupported request' } })
      return
    }
    // "decline" refuses and lets the turn continue; "cancel" would interrupt it.
    // availableDecisions only lists what a UI may offer (0.179 omits "decline"
    // there), while the response schema always accepts it.
    const decline = () => this.write({ id: requestId, result: { decision: 'decline' } })
    const itemId = string(p.itemId)
    const item = this.items.get(itemId)
    if (
      !item ||
      !this.turnId ||
      this.interrupting ||
      p.threadId !== this.threadId ||
      p.turnId !== this.turnId ||
      this.approvals.size + this.checking.size >= MAX_PENDING ||
      item.type !== (command ? 'commandExecution' : 'fileChange')
    )
      return decline()

    const policy = command ? this.policyFor(p, item) : null
    if (policy?.verdict === 'decline') {
      this.record('notice:' + randomUUID(), {
        role: 'notice',
        text: 'Comando destrutivo recusado pelo Pitwall: ' + stripUnsafeDisplay(policy.command),
      })
      this.update()
      return decline()
    }

    // A server may ask for session-wide grants or approval for stdio.
    // The one-shot command/file UI cannot describe those requests accurately.
    if (
      p.grantRoot != null ||
      p.additionalPermissions != null ||
      (Array.isArray(p.availableDecisions) && !p.availableDecisions.includes('accept')) ||
      (p.kind != null && p.kind !== 'command')
    )
      return decline()
    if (this.checking.has(requestId)) return
    if (Array.from(this.approvals.values()).some((a) => a.requestId === requestId)) return
    const detail = command
      ? string(p.command) || string(item.command)
      : list(item.changes)
          .map((change) => {
            const { path, diff, kind } = object(change)
            const action = object(kind)
            const to = string(action.move_path) || string(action.movePath)
            const file = [string(path), to].filter(Boolean).join(' → ')
            return [string(action.type), file, string(diff)].filter(Boolean).join('\n')
          })
          .join('\n\n')
    const { host, protocol } = object(p.networkApprovalContext)
    const network =
      p.networkApprovalContext == null
        ? undefined
        : { host: string(host), protocol: string(protocol) }
    // Without a destination there is nothing for the user to judge.
    if (network && (!network.host || !network.protocol)) return decline()
    const shown = network ? `${network.protocol} ${network.host}` : ''
    if (shown.length > 512) return decline()
    const cwd = string(p.cwd) || string(item.cwd) || this.opts.cwd
    if (!detail.trim() || detail.length > MAX_APPROVAL || cwd.length > 4096) return decline()
    // Never offer one-click approval for a different action than the one displayed.
    if (
      stripUnsafeDisplay(detail) !== detail ||
      stripUnsafeDisplay(cwd) !== cwd ||
      stripUnsafeDisplay(shown) !== shown ||
      this.opts.redact(shown) !== shown ||
      this.opts.redact(detail) !== detail ||
      this.opts.redact(cwd) !== cwd
    ) {
      this.state.error = 'Pedido recusado porque havia dados ocultos na ação ou na pasta.'
      this.update()
      return decline()
    }
    const view: CodexApproval = {
      id: randomUUID(),
      kind: command ? 'command' : 'file',
      detail,
      reason: this.opts.redact(string(p.reason)).slice(0, 2048) || null,
      cwd,
      ...(network ? { network } : {}),
    }
    if (
      policy?.verdict === 'accept' &&
      this.sandbox === 'workspace-write' &&
      !network &&
      isInside(cwd, this.opts.cwd)
    ) {
      const commands = [string(p.command), string(item.command)]
      void this.acceptUnlessRisky(requestId, itemId, view, cwd, commands)
      return
    }
    this.approvals.set(view.id, { requestId, itemId, view })
    this.update()
  }

  // Every accepted command can run hooks, `git add` included (post-index-change).
  // A push also depends on the repository configuration for its destination.
  private async acceptUnlessRisky(
    requestId: RequestId,
    itemId: string,
    view: CodexApproval,
    cwd: string,
    commands: string[],
  ) {
    this.checking.set(requestId, itemId)
    const { env } = this.opts
    const risk =
      (await hookRisk(await this.hookSetup, cwd, env)) ??
      (await pushRisk(commands.flatMap(codexPushRefs), cwd, env))
    // Resolved, interrupted or closed while git was running.
    if (!this.checking.delete(requestId) || this.interrupting) return
    if (risk) {
      const reason = this.opts.redact(stripUnsafeDisplay(risk))
      view = { ...view, reason: [reason, view.reason].filter(Boolean).join(' ') }
      this.approvals.set(view.id, { requestId, itemId, view })
    } else {
      // Plain "accept": never the amendment, which would store a permanent rule.
      this.write({ id: requestId, result: { decision: 'accept' } })
      this.record('notice:' + randomUUID(), {
        role: 'notice',
        text: 'Permitido automaticamente pelo Pitwall: ' + codexShellScript(view.detail),
      })
    }
    this.update()
  }

  // commandActions is a best-effort view of the same command: it can refuse a
  // request, but only the command that will run can get it accepted.
  private policyFor(p: JsonObject, item: JsonObject) {
    const verdict = (command: string) => codexCommandPolicy(command, this.opts.denylist)
    const commands = [string(p.command), string(item.command)].filter(Boolean)
    const actions = list(p.commandActions).map((action) => string(object(action).command))
    const denied = [...commands, ...actions].find((command) => verdict(command) === 'decline')
    if (denied !== undefined) return { verdict: 'decline' as const, command: denied }
    const accepted = commands.length > 0 && commands.every((c) => verdict(c) === 'accept')
    return { verdict: accepted ? ('accept' as const) : ('ask' as const) }
  }

  answer(id: string, decision: 'accept' | 'decline') {
    const req = this.approvals.get(id)
    if (
      !req ||
      !this.turnId ||
      this.interrupting ||
      !this.items.has(req.itemId) ||
      (decision !== 'accept' && decision !== 'decline')
    ) {
      throw new Error('O pedido de aprovação do Codex não está mais disponível.')
    }
    this.write({ id: req.requestId, result: { decision } })
    this.approvals.delete(id)
    this.update()
  }
}
