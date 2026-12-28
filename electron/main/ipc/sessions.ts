import { app, ipcMain } from 'electron'
import { readCodexMessages } from '../services/codex-chat'
import { codexConversationIds } from '../services/codex-conversation'
import {
  codexHistory,
  codexOriginator,
  codexResumeTarget,
  saveCodexSessionTitle,
  type CodexOrigin,
} from '../services/codex-thread'
import { scrubHistory } from '../services/baton/local-briefing'
import {
  finishCodexTerminalResume,
  trackCodexTerminalResume,
  waitForBatonClient,
} from '../services/baton/readiness'
import { currentSessionIds } from '../services/session-conversation'
import { parseComplexity, type Complexity } from '../services/codex-routing'
import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { getDb } from '../services/db'
import { chatFallbackCounters, noteChatFallback } from '../services/chat-fallback-counter'
import { CHAT_FALLBACK_KINDS, CHAT_FALLBACK_REASONS } from '../../../shared/chat/fallback'
import {
  clearConversationHibernated,
  isConversationHibernated,
  markHibernated,
} from '../services/hibernate/hibernated-store'
import { requestDraftFlush } from './composer-drafts'
import {
  latestSpawnArgs,
  relaunchFlags,
  type SpawnArgs,
} from '../services/spawn-args'
import { sweepAfterDraftFlush, sweepImageTempsKeepingDrafts } from '../services/image-temp-sweep'
import {
  forgetSessionPositions,
  inheritSessionCanvasFields,
  setSessionManualTitle,
} from '../services/canvas-store'
import { resolveRepoPath } from '../services/repo-path'
import { canonicalDir, resolveFeatureWorktree } from '../services/work-dir'
import { ptyManager } from '../services/pty-manager'
import {
  assertNotOpenElsewhere,
  ptyMovedToOtherConversation,
} from '../services/conversation-holder'
import { CodexNativeClient } from '../services/codex-native-client'
import { nativeSessions, nativeCodex, requireNativeCodex } from '../services/codex-native'
import { createSecretRedactor, sessionSpawnEnv } from '../services/custom-env'
import * as handoffStore from '../services/handoff-store'
import * as requestStore from '../services/handoff-requests'
import { wakeMotherFor } from '../services/handoff/handoff-wake'
// formatPtyInjection vive em services/handoff/inject.ts (fonte canônica, sem
// dependência de electron). Reexportado abaixo para não quebrar quem importa
// de './sessions' (ex.: sessions.test.ts).
import { formatPtyInjection } from '../services/handoff/inject'
import { featureMemory } from '../services/feature-memory'
import { exportLoopDoc } from '../services/loop-export'
import { buildSessionSystemPrompt } from './session-system-prompt'
import {
  sessionActivityService,
  findTranscriptPath,
  buildSessionsFileIndex,
  buildSessionsFileIndexAsync,
  readTranscriptTitle,
  readTail,
  deriveEnrichment,
  isPidAlive,
  mapStatus,
  attentionReasonForPty,
} from '../services/session-activity'
import { livePtySessionInfo } from './live-session-pty'
import { buildSessionEndpoint } from '../services/mcp/session-identity'
import { tuiMenuWatch, type AttentionRespondedEvent } from '../services/tui-menu-watch'
import { recordAttentionResponse } from '../services/attention-response-store'
import { notifyCrewPermission } from '../services/crew-permission-notify'
import { setRendererFocusedSession } from '../services/notifications'
import { broadcast } from '../services/notify'
import { perfCount, perfOut } from '../services/perf-probe'
import { createPtyDataCoalescer } from '../services/pty-data-coalescer'
import { ptyDataRouter, registerPtyDataRouterIpc } from './pty-data-router'
import { getIdleHibernator } from '../services/hibernate/idle-hibernator'
import { scopeOomWatch } from '../services/scope-oom-watch'
import { OomAutoResume } from '../services/scope-oom-resume'
import { getMcpRuntime } from '../services/mcp/server'
import {
  buildSessionSettings,
  removeSessionSettings,
  writeSessionSettings,
  type SessionSettings,
} from '../services/session-settings'
import {
  mcpClientConfigPath,
  removeSessionMcpConfig,
  writeSessionMcpClientConfig,
} from '../services/mcp/config'
import { chatTranscriptService } from '../services/chat-transcript-service'
import {
  resolvePermissionMode,
  resolveDisallowedTools,
  resolveModel,
  resolveEffort,
  resolveAdvisor,
  permissionModeForHandoffMode,
  handoffChildSettings,
  assertAutonomousSpawnGuarded,
  codexPolicyFor,
  DESTRUCTIVE_DENYLIST,
  resolveCodexModel,
} from '../services/spawn-flags'
import { getChildLearnedAllow } from '../services/handoff/child-learned-rules'
import { setSpawnHandoffChild, setWakeHandoffChild } from '../services/handoff/spawn-child'
import { handoffHasOwnWorktree } from '../services/handoff/own-worktree'
import { preTrustClaudeDirs } from '../services/handoff/claude-trust'
import { MANUAL_FEATURE_SOURCE } from '../services/feature-session-resolver'
import { getProvider, providerSupportsTuiMenus } from '../services/providers/registry'
import type { AgentProvider, LaunchOpts } from '../services/providers/types'
import {
  buildImageFilename,
  isImageTempFile,
  isSessionImageTempFile,
} from '../services/image-temp'
import { mapLiveSessionRepo, type LiveSessionJoinRow } from './live-session-mapping'
import { unregisteredPtyStatus } from '../services/unregistered-pty-status'
import type {
  Session,
  SpawnSessionInput,
  ResumeSessionInput,
  ResumeSessionResult,
  SessionSummary,
  FeatureSessionSummary,
  SessionFeatureLink,
  LiveSessionInfo,
  ChatTranscript,
  Handoff,
  HandoffStatus,
  WokenHandoffChild,
  AgentProviderId,
  AttentionRespondInput,
  SessionRenamedEvent,
  PtyExitEvent,
  BacklogReply,
} from '../../../shared/types/ipc'

interface SessionRow {
  id: string
  repo_id: string | null
  cc_session_id: string | null
  title: string | null
  title_source: 'manual' | 'auto' | null
  pane_id: string | null
  status: 'running' | 'exited' | 'crashed' | 'closed_by_user'
  started_at: number
  ended_at: number | null
  provider?: AgentProviderId
}

interface RepoPathRow {
  path: string
  label: string
}

// O renderer só manda a intenção; as teclas saem do menu fresco no main.
const attentionActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('select'), optionIndex: z.number().int().nonnegative() }),
  z.object({
    kind: z.literal('other'),
    optionIndex: z.number().int().nonnegative(),
    text: z.string().min(1).max(4000),
  }),
  z.object({
    kind: z.literal('amend'),
    optionIndex: z.number().int().nonnegative(),
    text: z.string().min(1).max(4000),
  }),
  z.object({
    kind: z.literal('plan'),
    intent: z.enum([
      'approve-auto',
      'approve-accept-edits',
      'approve-manual',
      'approve-bypass',
      'approve-clear-context',
      'feedback',
      'keep-planning',
      'reject',
    ]),
    text: z.string().min(1).max(4000).optional(),
  }),
])
const attentionRespondSchema: z.ZodType<AttentionRespondInput> = z.object({
  sessionId: z.string().min(1),
  fingerprint: z.string().min(1),
  menuSeq: z.number().int().positive(),
  action: attentionActionSchema,
})
const attentionSessionSchema = z.string().min(1)
const chatFallbackSchema = z.object({
  kind: z.enum(CHAT_FALLBACK_KINDS),
  reason: z.enum(CHAT_FALLBACK_REASONS),
})

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Whitelists + resolução de flags (permission-mode, denylist destrutivo, model,
// effort, advisor) vivem em services/spawn-flags.ts — módulo PURO compartilhado
// com o job-runner headless. Re-exportamos resolvePermissionMode/resolveDisallowedTools
// para manter a superfície pública de './sessions' estável (sessions.test importa daqui).
export { resolvePermissionMode, resolveDisallowedTools } from '../services/spawn-flags'

const toSession = (row: SessionRow): Session => ({
  id: row.id,
  repoId: row.repo_id,
  ccSessionId: row.cc_session_id,
  title: row.title,
  titleSource: row.title_source,
  paneId: row.pane_id,
  status: row.status,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  provider: row.provider,
})

// Default de todo spawn sem provider explícito, e o ÚNICO dos caminhos de
// resume/relink: só o claude tem id nativo para retomar.
const SESSION_PROVIDER: AgentProviderId = 'claude'

function readPref(key: string): string | undefined {
  const row = getDb().prepare('SELECT value FROM app_prefs WHERE key = ?').get(key) as
    { value: string } | undefined
  return row?.value?.trim()
}

function resolveAgentCommand(): string {
  return getProvider(SESSION_PROVIDER).resolveCommand(readPref)
}

const SCRATCH_DIR_KEY = 'scratch_dir'
const QUICK_SESSION_NAME = 'Sessão rápida'

// Guard antes de lançar o PTY: se o diretório do repo não existe, o spawn falha
// tarde com erro opaco. statSync (não existsSync) segue symlinks e lança em link
// quebrado — assim detectamos também repos apontando pra symlink morto.
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function assertRepoDirExists(path: string): void {
  if (isDirectory(path)) return
  throw new Error(
    `Repositório não existe no disco: ${path}. Restaure o diretório (ou ative o auto-clone) antes de abrir uma sessão.`,
  )
}

// cwd da filha de handoff = o work_dir gravado no create, que é a chave da posse.
// Recalcular (feature_repos pode mudar entre o create e o spawn) poria a filha
// escrevendo num checkout diferente do que ela possui. Se o diretório sumiu do
// disco ela cai na raiz do repo — outro checkout, outra posse: rechecada contra
// o diretório novo e transferida, ou RECUSADA se outra filha que escreve já está
// lá. Filha plan não disputa posse. null = handoff sem work_dir (linha anterior à
// 057): o chamador segue a regra antiga.
function resolveHandoffChildCwd(
  handoff: Pick<Handoff, 'id' | 'mode' | 'status'>,
  repoPath: string,
): string | null {
  const workDir = handoffStore.workDirOf(handoff.id)
  if (!workDir) return null
  if (isDirectory(workDir)) return workDir
  if (handoff.mode !== 'plan' && handoff.status !== 'done') {
    const fallback = canonicalDir(repoPath)
    const owner = handoffStore.findActiveWriterByWorkDir(fallback)
    if (owner && owner.id !== handoff.id) {
      throw new Error(
        `O diretório de trabalho da filha (${workDir}) não existe mais, e a raiz do repo (${repoPath}) já tem outra filha que escreve (${owner.id}, status: ${owner.status}). A filha não sobe como writer ali: recrie o worktree, encerre a outra filha ou delegue de novo em modo plan.`,
      )
    }
    handoffStore.setWorkDir(handoff.id, fallback)
  }
  return repoPath
}

// Sessão avulsa (sem repo) roda numa pasta scratch dedicada — configurável via
// app_prefs (mesmo padrão de claude_command), default ~/ClaudeManager/scratch.
// Garante a existência antes do spawn (PTY com cwd inexistente falha).
function resolveScratchDir(): string {
  const row = getDb()
    .prepare('SELECT value FROM app_prefs WHERE key = ?')
    .get(SCRATCH_DIR_KEY) as { value: string } | undefined
  const dir = row?.value?.trim() || join(homedir(), 'ClaudeManager', 'scratch')
  mkdirSync(dir, { recursive: true })
  return dir
}

// B4: conecta a sessão ao MCP server do Pitwall (o formato do argumento é do
// provider — mcpInject). Se o server não subiu (EADDRINUSE → getMcpRuntime() null), não injeta nada —
// sessão sobe normal.
//
// Com `internalSessionId` (o sessions.id que ESTA sessão vai receber) escrevemos
// uma config DEDICADA em <userData>/mcp-sessions/<id>.json, cujo endpoint carrega
// a identidade da sessão. É esse carimbo — feito pelo APP, no spawn — que deixa
// o servidor MCP compartilhado saber qual sessão-mãe chamou uma tool. null cai
// no arquivo global (sem identidade), e falha de escrita degrada pro global em
// vez de derrubar o spawn.
function mcpConfigArg(internalSessionId: string | null): string {
  const runtime = getMcpRuntime()
  if (!runtime) return ''
  if (internalSessionId) {
    try {
      const path = writeSessionMcpClientConfig(
        { url: runtime.url, token: runtime.token, pid: process.pid },
        internalSessionId,
      )
      return getProvider(SESSION_PROVIDER).mcpInject({ configPath: path })
    } catch (err) {
      console.error('[sessions] per-session mcp config failed, using the global one:', err)
    }
  }
  return getProvider(SESSION_PROVIDER).mcpInject({ configPath: mcpClientConfigPath() })
}

// Provider que recebe o endpoint direto (Codex): URL com o carimbo da sessão na
// linha de comando, bearer pelo env da PTY. Sem arquivo de config por sessão.
function mcpLaunch(
  provider: AgentProvider,
  internalSessionId: string,
): { arg: string; env: Record<string, string> } {
  if (provider.mcpVia === 'config-file') return { arg: mcpConfigArg(internalSessionId), env: {} }
  const runtime = getMcpRuntime()
  if (!runtime) return { arg: '', env: {} }
  const { url } = buildSessionEndpoint(runtime, internalSessionId)
  return {
    arg: provider.mcpInject({ configPath: '', url }),
    env: provider.mcpEnv?.({ token: runtime.token }) ?? {},
  }
}

// Settings da sessão (denylist + política da filha) gravado em ARQUIVO antes do
// spawn; o argv leva só o path. Devolve null quando não há nada a entregar. Falha
// de escrita PROPAGA: subir sem o denylist abriria a sessão em silêncio.
function sessionSettingsFile(
  internalSessionId: string,
  base: SessionSettings | null,
  deny: readonly string[] | null,
): string | null {
  const settings = buildSessionSettings(base, deny)
  return settings ? writeSessionSettings(internalSessionId, settings) : null
}

// O claude vive em ~/.local/bin e o env do Electron GUI não herda o PATH do rc.
// Subimos o shell de login+interativo (-l -i carrega .zprofile/.zshrc) e damos
// `exec claude` para que o PTY encerre quando o claude sair.
function loginShellSpawn(
  innerCmd: string,
  interactive = true,
): { command: string; args: string[] } {
  if (process.platform === 'win32') {
    return { command: 'powershell.exe', args: ['-NoLogo', '-Command', innerCmd] }
  }
  const shell = process.env.SHELL || '/usr/bin/zsh'
  return { command: shell, args: ['-l', ...(interactive ? ['-i'] : []), '-c', `exec ${innerCmd}`] }
}

// Escreve um arquivo temporário em <userData>/tmp/<prefix>-<uuid>.md (mkdir
// recursivo). Retorna o path. Base compartilhada pra system-prompts injetados
// via --append-system-prompt-file (feature context e/ou handoff).
function writeTempPromptFile(prefix: string, content: string): string {
  const tmpDir = join(app.getPath('userData'), 'tmp')
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  const tmpPath = join(tmpDir, `${prefix}-${randomUUID()}.md`)
  writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o600 })
  return tmpPath
}

// Título gravado no JSONL da sessão (custom/ai-title). Best-effort: transcript
// ausente ou ilegível vira null — nunca derruba uma listagem.
function transcriptTitleOrNull(ccSessionId: string | null): string | null {
  if (!ccSessionId) return null
  try {
    const transcript = findTranscriptPath(ccSessionId)
    return transcript ? readTranscriptTitle(transcript) : null
  } catch {
    return null
  }
}

function tempDir(): string {
  return join(app.getPath('userData'), 'tmp')
}

// Grava uma imagem colada/arrastada no composer como BINÁRIO em
// <userData>/tmp/img-<sessionId>-<uuid>.<ext> e devolve o path absoluto. O
// renderer injeta esse path como texto no prompt (a CLI claude anexa a imagem a
// partir do caminho). Escreve um Uint8Array — nunca trata os bytes como utf8,
// que corromperia o arquivo.
function saveImageTemp(sessionId: string, bytes: ArrayBuffer | Uint8Array, mime: string): string {
  const dir = tempDir()
  mkdirSync(dir, { recursive: true })
  const tmpPath = join(dir, buildImageFilename({ id: randomUUID(), mime, sessionId }))
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  writeFileSync(tmpPath, data)
  return tmpPath
}

// Remove temporários de imagem que casam com o predicado, poupando os citados por
// um rascunho persistido ou por um item da fila durável (registerImageKeeper em
// send-prompt.ts).
function sweepImageTemps(predicate: (filename: string) => boolean): void {
  sweepImageTempsKeepingDrafts(getDb, tempDir(), predicate)
}

// Sweep de boot: num processo fresco só os rascunhos persistidos e os itens que a
// fila restaurou do app.db referenciam temps de imagem; o resto é órfão. Chamado
// uma vez no app.whenReady (index.ts).
export function sweepOrphanImageTemps(): void {
  sweepImageTemps(isImageTempFile)
}

// System-prompt anexado via --append-system-prompt-file: monta os segmentos
// (arquitetura do repo + contexto da feature + texto livre) e grava o arquivo
// temporário. ÚNICO caminho — spawn e resume passam por aqui, pra nunca mais
// divergirem. NUNCA bloqueia o spawn: qualquer falha vira sessão sem o bloco.
// Mesmo conteúdo do arquivo, como texto (provider sem flag de arquivo).
function buildSessionSystemPromptOrNull(opts: {
  repoId?: string | null
  featureId?: string | null
  systemPromptText?: string | null
}): string | null {
  try {
    return buildSessionSystemPrompt(opts) || null
  } catch (err) {
    console.error('[sessions] system-prompt build failed:', err)
    return null
  }
}

function writeSessionSystemPromptFile(opts: {
  repoId?: string | null
  featureId?: string | null
  systemPromptText?: string | null
}): string | null {
  try {
    const content = buildSessionSystemPrompt(opts)
    if (!content) return null
    return writeTempPromptFile(opts.featureId ? `feat-${opts.featureId}` : 'handoff', content)
  } catch (err) {
    console.error('[sessions] system-prompt injection failed:', err)
    return null
  }
}

// Compat: a montagem mora em providers/claude.ts (buildLaunch). Mantido com o
// nome/shape antigos (`claudeCmd`) porque sessions.test.ts e o histórico o usam.
export function buildSpawnInnerCmd(
  parts: Omit<LaunchOpts, 'command'> & { claudeCmd: string },
): string {
  const { claudeCmd, ...rest } = parts
  return getProvider(SESSION_PROVIDER).buildLaunch({ command: claudeCmd, ...rest })
}

// Reexport: mantém a superfície pública de './sessions' estável (sessions.test.ts
// importa formatPtyInjection daqui). A definição mora em handoff/inject.ts.
export { formatPtyInjection }

// Injeta um comando inicial no REPL do claude assim que o TUI sobe. Como não há
// sinal explícito de "pronto", esperamos o PRIMEIRO `data` do PTY daquela sessão
// (o banner inicial) e, após um debounce curto, escrevemos via bracketed-paste.
// `.trim()` só tira as bordas (NÃO os \n internos) — prompts multi-linha chegam
// íntegros. One-shot: remove o listener antes de escrever, nunca dispara 2x.
function injectInitialCommandOnFirstData(sessionId: string, command: string): void {
  const cmd = command.trim()
  if (!cmd) return
  let timer: ReturnType<typeof setTimeout> | null = null

  const onData = (e: { sessionId: string }) => {
    if (e.sessionId !== sessionId) return
    if (timer) return // já agendado pelo primeiro data
    timer = setTimeout(() => {
      // Remove AMBOS os listeners: a sessão segue viva após injetar, e deixar
      // o `exit` pendurado acumularia listeners no emitter singleton a cada
      // lançamento (MaxListenersExceededWarning após ~10 sessões vivas).
      ptyManager.off('data', onData)
      ptyManager.off('exit', onExit)
      try {
        ptyManager.write(sessionId, formatPtyInjection(cmd))
      } catch {
        // PTY já encerrou antes do debounce — nada a fazer.
      }
    }, 400)
  }

  // Se a PTY sair antes de injetar, descarta o listener pendente.
  const onExit = (e: { sessionId: string }) => {
    if (e.sessionId !== sessionId) return
    if (timer) clearTimeout(timer)
    ptyManager.off('data', onData)
    ptyManager.off('exit', onExit)
  }

  ptyManager.on('data', onData)
  ptyManager.on('exit', onExit)
}

type NativeStart = Parameters<CodexNativeClient['start']>[0]
interface NativeLaunch {
  start: NativeStart
  // 1º turno, enviado assim que a conversa abre. Faz parte do `ready`.
  kickoff?: string
  denylist?: readonly string[]
}

// Por que uma sessão nativa não chegou a abrir. O exit handler lê daqui o motivo
// que a filha de handoff não teve como reportar.
const nativeStartFailures = new Map<string, string>()

async function codexModels() {
  const command = getProvider('codex').resolveCommand(readPref)
  const env = sessionSpawnEnv()
  delete env.PITWALL_MCP_TOKEN
  const client = new CodexNativeClient({
    ...loginShellSpawn(command + ' app-server --listen stdio://', false),
    version: app.getVersion(),
    cwd: homedir(),
    env,
    redact: createSecretRedactor(),
    onChange() {},
    onThread() {},
    onExit() {},
  })
  try {
    return await client.models()
  } finally {
    client.close()
  }
}

function startNativeChat(
  id: string,
  cwd: string,
  innerCmd: string,
  env: NodeJS.ProcessEnv,
  origin: CodexOrigin,
  { start: options, kickoff, denylist }: NativeLaunch,
  prior: string[],
) {
  const redact = createSecretRedactor()
  const token = env.PITWALL_MCP_TOKEN
  let empty = !options.threadId
  function saveThread(threadId: string, codexEmpty: boolean) {
    getDb()
      .prepare('UPDATE sessions SET launch_json = ? WHERE id = ?')
      .run(JSON.stringify({ codexOrigin: origin, codexThreadId: threadId, codexEmpty }), id)
  }
  let timer: NodeJS.Timeout | undefined
  const client = new CodexNativeClient({
    ...loginShellSpawn(innerCmd, false),
    version: app.getVersion(),
    cwd,
    env,
    denylist,
    redact: (text) => scrubHistory(redact(token ? text.replaceAll(token, '[REDACTED]') : text)),
    onThread(threadId) {
      if (!UUID_RE.test(threadId)) throw new Error('Identificador inválido do Codex.')
      saveThread(threadId, empty)
    },
    beforeSend(threadId) {
      if (!empty) return
      // Mark the thread nonempty before writing to stdio, including queued sends.
      saveThread(threadId, false)
      empty = false
    },
    onChange() {
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        sessionActivityService.nativeChanged(id)
        broadcast('sessions:codex-native-changed', id)
      }, 50)
    },
    onExit(exitCode) {
      clearTimeout(timer)
      if (!nativeSessions.delete(id)) return
      broadcast('sessions:codex-native-changed', id)
      ptyManager.emit('exit', { sessionId: id, exitCode, signal: null })
    },
  })
  const ready = client.start(options).then(() => (kickoff ? client.send(kickoff) : undefined))
  nativeSessions.set(id, { client, ready })
  void ready
    .then(() => {
      if (nativeCodex(id) === client) ptyManager.emit('native-ready', { sessionId: id, prior })
    })
    .catch((err: unknown) => {
      if (nativeCodex(id) === client)
        nativeStartFailures.set(id, err instanceof Error ? err.message : String(err))
      client.close()
    })
}

// Cria o registro em `sessions`, dispara o PTY com o innerCmd dado e devolve o Session.
// Spawn novo e resume diferem só no innerCmd (--session-id <novo> vs --resume <existente>).
function startSession(opts: {
  // Pré-gerado pelo chamador quando o innerCmd precisa conhecê-lo ANTES do
  // spawn (é o caso do mcp-config por sessão: o arquivo tem o id no nome e no
  // endpoint). Omitido → gera aqui, como antes.
  id?: string
  // null = provider sem id nativo (Codex): a sessão vive só pelo sessions.id.
  ccSessionId: string | null
  repoId: string | null
  cwd: string
  innerCmd: string
  featureId?: string | null
  // Quem pôs o vínculo (sessions.feature_source). Só o resume passa: sem ele a
  // linha nova perdia o 'manual' do usuário e a posse do resolvedor contínuo.
  featureSource?: string | null
  initialCommand?: string
  cols?: number
  rows?: number
  provider?: AgentProvider
  env?: Record<string, string>
  // Flags com que este processo subiu (sessions.spawn_args): o wake de uma
  // hibernação as reaplica.
  native?: NativeLaunch
  prior?: string[]
  previousEmptyId?: string
  codexOrigin?: CodexOrigin
  spawnArgs?: SpawnArgs | null
}): Session {
  const provider = opts.provider ?? getProvider(SESSION_PROVIDER)
  const db = getDb()
  const id = opts.id ?? randomUUID()
  let row: SessionRow = {
    id,
    repo_id: opts.repoId,
    cc_session_id: opts.ccSessionId,
    title: null,
    title_source: null,
    pane_id: null,
    status: 'running',
    started_at: Date.now(),
    ended_at: null,
    provider: provider.id,
  }
  // O settings da sessão já foi gravado pelo chamador: qualquer falha daqui até
  // a PTY existir (INSERT ou spawn) precisa removê-lo, senão fica órfão até o boot.
  let inserted = false
  try {
    db.prepare(
      `INSERT INTO sessions
     (id, repo_id, cc_session_id, title, pane_id, status, started_at, ended_at, feature_id, provider, feature_source, spawn_args)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      row.id,
      row.repo_id,
      row.cc_session_id,
      row.title,
      row.pane_id,
      row.status,
      row.started_at,
      row.ended_at,
      opts.featureId ?? null,
      row.provider,
      opts.featureSource ?? null,
      opts.spawnArgs ? JSON.stringify({ ...opts.spawnArgs, cwd: opts.cwd }) : null,
    )
    inserted = true
    if (opts.codexOrigin) {
      db.prepare('UPDATE sessions SET launch_json = ? WHERE id = ?').run(
        JSON.stringify({
          codexOrigin: opts.codexOrigin,
          codexThreadId: opts.native?.start.threadId ?? opts.previousEmptyId,
          codexEmpty: opts.native && !opts.native.start.threadId,
        }),
        id,
      )
    }
    const inheritedTitle = row.cc_session_id
      ? inheritSessionCanvasFields(row.id, row.cc_session_id)
      : null
    if (inheritedTitle) row = { ...row, title: inheritedTitle, title_source: 'manual' }

    const env = { ...sessionSpawnEnv(), ...opts.env }
    if (opts.native) {
      startNativeChat(
        id,
        opts.cwd,
        opts.innerCmd,
        env,
        opts.codexOrigin ?? { session: id, started: row.started_at },
        opts.native,
        opts.prior ?? [],
      )
    } else {
      const { command, args } = loginShellSpawn(opts.innerCmd)
      ptyManager.spawn({
        sessionId: row.id,
        command,
        args,
        cwd: opts.cwd,
        cols: opts.cols,
        rows: opts.rows,
        env,
        sampleActivity: !provider.supports.nativeTranscript,
      })
    }
  } catch (err) {
    if (inserted) {
      db.prepare("UPDATE sessions SET status = 'crashed', ended_at = ? WHERE id = ?").run(
        Date.now(),
        row.id,
      )
    }
    // Sem PTY não haverá exit para limpar o settings gravado no pré-spawn.
    removeSessionSettings(row.id)
    throw err
  }

  // Sem índice nativo de status (~/.claude/sessions), o status vem da PTY.
  if (!provider.supports.nativeTranscript) sessionActivityService.trackPty(row.id)

  if (opts.initialCommand) {
    injectInitialCommandOnFirstData(row.id, opts.initialCommand)
  }

  return opts.native ? { ...toSession(row), codexNative: true } : toSession(row)
}

// Spawn de sessão NOVA, extraído do handler `sessions:spawn` para ser chamável
// SEM renderer (ex.: job-runner no processo main, que não tem BrowserWindow). O
// broadcast de PTY é no-op com zero janelas, então nada aqui exige renderer.
// Mantém a MESMA ordem de validação/flags do handler original — o main é a
// autoridade que re-valida model/effort/advisor/permission contra as whitelists.
export function spawnSession(
  input: SpawnSessionInput & { codexComplexity?: Complexity },
  expectedCwd?: string | null,
  codexResume?: { threadId: string; o: CodexOrigin; prior?: string[]; empty?: boolean },
): Session {
  const db = getDb()
  const repoId = input.repoId ?? null
  // Id desconhecido lança aqui, antes de qualquer efeito (linha no banco, PTY).
  const provider = getProvider(input.provider)
  const native = input.codexNative === true

  // Permission mode validado contra a whitelist; em modo autônomo aplica SEMPRE o
  // denylist destrutivo canônico (o renderer não consegue enfraquecê-lo). Filha
  // de handoff num provider sem trava equivalente é recusada antes do spawn, e
  // antes de o cwd ser resolvido: sem o worktree, a posse iria para a raiz do repo.
  const permissionMode = resolvePermissionMode(input.permissionMode)
  assertAutonomousSpawnGuarded(provider.id, permissionMode, Boolean(input.handoffChild), {
    native,
    ownWorktree:
      provider.id === 'codex' && input.handoffId ? handoffHasOwnWorktree(input.handoffId) : false,
  })

  // Sessão avulsa (repoId null): roda no scratch dir, sem vínculo com repo.
  let cwd: string
  let defaultName: string
  let repoPath: string | null = null
  if (repoId) {
    const repo = db
      .prepare('SELECT path, label FROM repos WHERE id = ?')
      .get(repoId) as RepoPathRow | undefined
    if (!repo) throw new Error(`repo not found: ${repoId}`)
    // repos.path legado pode ser RELATIVO (bug do importer do sync antigo):
    // resolve contra o vault root antes do guard e do cwd do spawn.
    repoPath = resolveRepoPath(repo.path)
    assertRepoDirExists(repoPath)
    // Filha de handoff: o diretório gravado no create (a posse), sem recalcular.
    // Senão, feature com worktree registrado pra ESTE repo manda no cwd; sem
    // worktree (ou com o diretório já removido) a sessão nasce na raiz do repo.
    const handoff = input.handoffId ? handoffStore.get(input.handoffId) : null
    cwd =
      (handoff ? resolveHandoffChildCwd(handoff, repoPath) : null) ??
      resolveFeatureWorktree(input.featureId ?? null, repoId) ??
      repoPath
    defaultName = repo.label
  } else {
    cwd = resolveScratchDir()
    defaultName = QUICK_SESSION_NAME
  }

  // O diretório esperado vem do registro da origem, nunca de um caminho
  // passado pelo renderer. Evita passar o trabalho para outro checkout em silêncio.
  if (expectedCwd && resolve(expectedCwd) !== resolve(cwd)) {
    throw new Error('A pasta de trabalho mudou. Confira o worktree da sessão antes de transferir.')
  }

  const sessionId = randomUUID()
  const name = input.name?.trim() || defaultName

  if (!UUID_RE.test(sessionId)) throw new Error(`invalid session id: ${sessionId}`)
  if (native && (provider.id !== 'codex' || input.initialCommand)) {
    throw new Error('Esta sessão precisa iniciar no terminal.')
  }
  const codexComplexity =
    native && input.handoffChild ? parseComplexity(input.codexComplexity) : undefined
  const codexEffort =
    provider.id === 'codex' && input.codexEffort != null
      ? z
          .string()
          .regex(/^[a-z][a-z0-9_-]{0,31}$/)
          .parse(input.codexEffort)
      : undefined
  const command = provider.resolveCommand(readPref)

  // Filha não tem humano olhando o terminal: o diálogo de trust de um repo nunca
  // aberto a deixaria parada antes do 1º turno. Falha aqui não bloqueia o spawn.
  if (input.handoffChild && provider.id === 'claude' && repoPath) {
    preTrustClaudeDirs([cwd, repoPath])
  }
  const disallowedTools = resolveDisallowedTools(permissionMode, input.disallowedTools, {
    handoffChild: Boolean(input.handoffChild),
  })

  // Defesa em profundidade: só passa adiante o valor que estiver na whitelist.
  const model =
    provider.id === 'claude' ? resolveModel(input.model) : resolveCodexModel(input.model)
  const effort = resolveEffort(input.effort)
  const advisorModel = resolveAdvisor(input.advisorModel)

  // Provider com arquivo de system-prompt (claude) recebe o path; os outros, o texto.
  const systemPromptFilePath =
    provider.id === 'claude'
      ? writeSessionSystemPromptFile({
          repoId,
          featureId: input.featureId,
          systemPromptText: input.systemPromptText,
        })
      : null
  const systemPromptText =
    provider.id === 'claude'
      ? null
      : buildSessionSystemPromptOrNull({
          repoId,
          featureId: input.featureId,
          systemPromptText: input.systemPromptText,
        })

  // Id INTERNO (sessions.id) gerado aqui, antes do innerCmd: é ele que carimba
  // a identidade da sessão no mcp-config, e o mesmo valor vai pro startSession.
  const internalSessionId = randomUUID()
  const mcp = mcpLaunch(provider, internalSessionId)

  const innerCmd = native
    ? command + ' app-server --listen stdio://' + mcp.arg
    : provider.buildLaunch({
        command,
        sessionId,
        name,
        codexThreadId: codexResume?.threadId,
        codexEffort,
        codexAutoReview:
          input.codexAutoReview === true &&
          !!repoId &&
          !input.handoffChild &&
          !input.handoffId &&
          !codexResume,
        mcpConfigArg: mcp.arg,
        model,
        effort,
        advisorModel,
        systemPromptFilePath,
        permissionMode,
        // Denylist + (só na filha de handoff) a política canônica do main — o renderer
        // não escolhe settings, só sinaliza que é filha. Só o claude lê o arquivo.
        settingsFilePath:
          provider.id === 'claude'
            ? sessionSettingsFile(
                internalSessionId,
                input.handoffChild
                  ? handoffChildSettings(permissionMode, getChildLearnedAllow())
                  : null,
                disallowedTools,
              )
            : null,
        initialPrompt: input.initialPrompt,
        systemPromptText,
      })

  const session = startSession({
    id: internalSessionId,
    // O --session-id só existe no claude; sem id nativo a linha nasce sem ele.
    ccSessionId: provider.supports.resume ? sessionId : null,
    repoId,
    cwd,
    innerCmd,
    featureId: input.featureId,
    initialCommand: input.initialCommand,
    cols: input.cols,
    rows: input.rows,
    provider,
    codexOrigin: codexResume?.empty
      ? { session: codexResume.o.session, started: Date.now() }
      : codexResume?.o,
    prior: codexResume?.prior,
    previousEmptyId: codexResume?.empty ? codexResume.threadId : undefined,
    native: native
      ? {
          start: {
            threadId: codexResume?.empty ? undefined : codexResume?.threadId,
            model: model ?? undefined,
            effort: codexEffort,
            complexity: codexComplexity,
            requireCatalogModel: !!input.handoffChild && !!model && !codexResume,
            sandbox: codexPolicyFor(permissionMode).sandbox,
            developerInstructions: systemPromptText ?? undefined,
          },
          kickoff: input.initialPrompt?.trim() || undefined,
          denylist: input.handoffChild ? DESTRUCTIVE_DENYLIST : undefined,
        }
      : undefined,
    env:
      provider.id === 'codex'
        ? {
            ...mcp.env,
            CODEX_INTERNAL_ORIGINATOR_OVERRIDE: codexOriginator(
              native && codexResume ? codexResume.o.session : internalSessionId,
            ),
          }
        : mcp.env,
    spawnArgs: {
      ...(native ? { codexNative: true } : {}),
      ...(codexEffort ? { codexEffort } : {}),
      ...(codexComplexity ? { codexComplexity } : {}),
      model,
      effort,
      advisorModel,
      permissionMode,
      disallowedTools,
      // O briefing privado do Codex não deve
      // sobreviver ao arquivo temporário como cópia em sessions.spawn_args.
      systemPromptText: provider.supports.resume ? input.systemPromptText?.trim() || null : null,
      handoffChild: Boolean(input.handoffChild),
    },
  })

  // Sem `-n` na CLI (Codex): o nome só existe aqui, e é dele que a lista viva
  // e o mapa tiram o rótulo.
  if (!provider.supports.nativeTranscript && !input.handoffChild) {
    const titleSource = saveCodexSessionTitle(session.id, name, {
      manual: Boolean(input.name?.trim()),
      previousId: input.handoffId ? undefined : codexResume?.prior?.[0],
    })
    return { ...session, title: name, titleSource }
  }

  // O alias da filha é o ENDEREÇO do peer (SendMessage.to == o `-n <name>`).
  // Espelha em sessions.title como 'manual' pra o rename automático do Claude
  // Code não trocar o endereço debaixo do orquestrador (migration 030).
  if (input.handoffChild) {
    db.prepare("UPDATE sessions SET title = ?, title_source = 'manual' WHERE id = ?").run(
      name,
      session.id,
    )
    return { ...session, title: name, titleSource: 'manual' }
  }

  return session
}

// Status TERMINAIS do handoff: o trabalho acabou (bem ou mal). Todo o resto
// ('pending' | 'approved' | 'running' | 'needs_input' | 'interrupted') é
// recuperável — em especial running/needs_input ÓRFÃOS, que continuam com esse
// status até o reconcileStuck passar.
export const TERMINAL_HANDOFF_STATUSES: ReadonlySet<HandoffStatus> = new Set<HandoffStatus>([
  'done',
  'rejected',
  'failed',
])

// Fora do relance de filha: voltam pelo resume comum. 'done' NÃO entra: a filha
// que entregou volta com a identidade dela (apelido, permissão, --settings), e o
// handoff segue done. O guard do resume é este conjunto, não "== interrupted".
const UNRESUMABLE_HANDOFF_STATUSES: ReadonlySet<HandoffStatus> = new Set<HandoffStatus>([
  'rejected',
  'failed',
])

export interface ResumeHandoffChildResult {
  handoff: Handoff
  session: Session
  // true = a PTY da filha JÁ estava viva; nada foi spawnado e `session` é a
  // sessão existente — ao chamador cabe só focá-la.
  alreadyRunning: boolean
}

// Retoma a sessão-filha de um handoff: re-spawna via `claude --resume` (recupera
// o histórico do transcript), preservando o ALIAS (-n, que é o endereço do peer)
// e o --settings da filha (sem ele as mensagens da mãe voltam a ficar `held` em
// silêncio), re-injeta o kickoff e re-aponta handoffs.child_session_id pro novo
// sessions.id via markRunning.
//
// Handoff 'done': o mesmo relance devolve a identidade, mas o trabalho entregue
// fica entregue — sem markRunning, sem kickoff e sem disputar a posse do diretório.
//
// Vive aqui (não em services/) porque reusa os helpers de spawn deste módulo —
// resolveAgentCommand, mcpConfigArg, startSession, findTranscriptPath,
// injectInitialCommandOnFirstData. Mover o helper pra fora arrastaria todos eles
// (e o ciclo com mcp/server) sem ganho nenhum.
export function resumeHandoffChild(
  id: string,
  // kickoff: 1º turno da filha retomada, injetado SÓ quando o chamador o fornece.
  // Nada de default implícito: o relink do `sessions:resume` (usuário retomando
  // pelo switcher uma sessão que um dia foi filha) não pode fazer a sessão começar
  // a trabalhar sozinha. Quem pede trabalho passa o texto — o painel manda o
  // defaultResumeKickoff, e a adoção manda o dela (quem foi adotada nunca viu
  // briefing nenhum, e este é o único turno onde ela descobre o próprio apelido).
  // origin 'renderer' = veio do sessions:resume (a pane já sabe que retomou).
  opts: { cols?: number; rows?: number; kickoff?: string; origin?: ResumeOrigin } = {},
): ResumeHandoffChildResult {
  const db = getDb()
  const handoff = handoffStore.get(id)
  if (!handoff) throw new Error(`Handoff não encontrado: ${id}`)
  if (UNRESUMABLE_HANDOFF_STATUSES.has(handoff.status)) {
    throw new Error(`Não dá pra retomar um handoff com status ${handoff.status}.`)
  }
  const delivered = handoff.status === 'done'
  if (!handoff.childSessionId) {
    throw new Error('Handoff não tem sessão-filha registrada para retomar.')
  }

  // childSessionId é o sessions.id interno; o --resume precisa do cc_session_id
  // (o session-id do Claude, gravado no spawn original). O title é o alias
  // fixado no spawn — é o endereço do peer e tem que sobreviver ao resume.
  const childRow = db
    .prepare(
      `SELECT id, repo_id, cc_session_id, title, title_source, pane_id, status, started_at, ended_at, provider
         FROM sessions WHERE id = ?`,
    )
    .get(handoff.childSessionId) as SessionRow | undefined

  // Guard de filha VIVA: spawnar de novo criaria um 2º PTY sobre o MESMO
  // transcript, e dois xterms atrelados à mesma PTY brigam pelo resize (o TUI
  // fica ilegível pra ambos). Se a PTY já está no ar, não spawna — devolve a
  // sessão existente pro chamador focar o pane que já existe.
  if (childRow && ptyManager.isRunning(handoff.childSessionId)) {
    return {
      handoff: clearEndedByUser(handoff),
      session: toSession(childRow),
      alreadyRunning: true,
    }
  }

  // Posse do diretório ANTES do spawn: o markRunning lá embaixo reativa o handoff
  // e o índice da 057 o recusa se outra filha que escreve já ocupa o mesmo
  // diretório (ex.: este foi substituído por force). Recusado depois do
  // startSession, a PTY já estaria no ar editando sem vínculo — o acidente que a
  // posse existe pra evitar. Filha em 'plan' não disputa a posse, nem a que já
  // entregou (não volta a ser writer ativa).
  // Se o diretório sumiu, a recheck contra o novo é do resolveHandoffChildCwd,
  // mais abaixo e ainda antes do spawn.
  const workDir = handoffStore.workDirOf(handoff.id)
  if (workDir && isDirectory(workDir) && handoff.mode !== 'plan' && !delivered) {
    const owner = handoffStore.findActiveWriterByWorkDir(workDir)
    if (owner && owner.id !== handoff.id) throw new handoffStore.HandoffDuplicateError(owner)
  }

  const ccSessionId = childRow?.cc_session_id
  if (!ccSessionId || !UUID_RE.test(ccSessionId)) {
    throw new Error('Sessão-filha do handoff sem cc_session_id válido — não há o que retomar.')
  }

  // A conversa já tem PTY viva em OUTRA linha (a pane foi retomada pelo
  // switcher, ou acordada): um 2º --resume escreveria no mesmo JSONL. O handoff
  // passa a apontar para a linha viva, sem spawn.
  const alive = findAliveByCc(ccSessionId)
  if (alive) {
    if (delivered) {
      return { handoff: clearEndedByUser(handoff), session: toSession(alive), alreadyRunning: true }
    }
    const relinked = handoffStore.markRunning(id, alive.id)
    broadcast('handoff:updated', relinked)
    return { handoff: relinked, session: toSession(alive), alreadyRunning: true }
  }

  assertNotOpenElsewhere(ccSessionId)
  const priorSessionIds = sessionIdsOfCc(ccSessionId)

  // Gate de resumibilidade: o transcript JSONL precisa existir no disco.
  const transcript = findTranscriptPath(ccSessionId)
  if (!transcript) {
    throw new Error('O transcript da sessão-filha não foi encontrado — não é possível retomá-la.')
  }

  const repoId = handoff.targetRepoId
  const repo = db
    .prepare('SELECT path, label FROM repos WHERE id = ?')
    .get(repoId) as RepoPathRow | undefined
  if (!repo) throw new Error(`repo-alvo do handoff não encontrado: ${repoId}`)
  // repos.path legado pode ser RELATIVO (bug do importer do sync antigo).
  const repoPath = resolveRepoPath(repo.path)
  // Volta pro diretório que ela ocupava; se o worktree sumiu, cai na raiz do
  // repo com a posse rechecada (recusa antes de qualquer PTY).
  const cwd = resolveHandoffChildCwd(handoff, repoPath) ?? repoPath

  // Alias fixado no spawn tem precedência sobre o título do transcript: trocar
  // o `-n` no resume mudaria o endereço do peer e o orquestrador perderia a filha.
  // A linha apontada pode não ter title (o resume comum de antes da v0.86 não o
  // herdava): o alias vem então de outra linha da mesma conversa.
  const name =
    childRow?.title ||
    handoffStore.latestManualTitleOfCc(ccSessionId) ||
    readTranscriptTitle(transcript) ||
    `handoff: ${repo.label}`
  const command = resolveAgentCommand()
  // A filha retomada delega adiante (vira mãe em potencial) → carimbo próprio.
  const internalSessionId = randomUUID()

  // Permissão NÃO pode se perder no relance: sem `--permission-mode`, uma filha
  // que estava em `plan` (read-only) voltaria podendo editar, e uma autônoma
  // voltaria sem o denylist destrutivo. Resolvido pelas MESMAS funções do
  // spawnSession (whitelist + merge do HANDOFF_CHILD_DENY em modo autônomo).
  const permissionMode = resolvePermissionMode(permissionModeForHandoffMode(handoff.mode))
  const disallowedTools = resolveDisallowedTools(permissionMode, null, { handoffChild: true })
  // Model/effort/advisor do spawn da filha voltam também; a permissão segue do
  // modo do handoff (a autoridade sobre o que a filha pode fazer).
  const spawned = latestSpawnArgs(db, ccSessionId)
  const original = relaunchFlags(spawned, getChildLearnedAllow())

  // --settings também no resume: a filha retomada precisa continuar aceitando
  // SendMessage (sem isso as mensagens da mãe voltariam a ficar `held`).
  const innerCmd = getProvider(SESSION_PROVIDER).buildLaunch({
    command,
    sessionId: ccSessionId,
    resume: true,
    name,
    mcpConfigArg: mcpConfigArg(internalSessionId),
    model: original.model,
    effort: original.effort,
    advisorModel: original.advisorModel,
    systemPromptFilePath: null,
    permissionMode,
    settingsFilePath: sessionSettingsFile(
      internalSessionId,
      handoffChildSettings(permissionMode, getChildLearnedAllow()),
      disallowedTools,
    ),
  })

  const session = startSession({
    id: internalSessionId,
    ccSessionId,
    repoId,
    cwd,
    innerCmd,
    featureId: handoff.featureId,
    initialCommand: delivered ? undefined : opts.kickoff,
    cols: opts.cols,
    rows: opts.rows,
    spawnArgs: {
      model: original.model,
      effort: original.effort,
      advisorModel: original.advisorModel,
      permissionMode,
      disallowedTools,
      systemPromptText: spawned?.systemPromptText ?? null,
      handoffChild: true,
    },
  })

  // O apelido é o ENDEREÇO do peer, e o relance cria uma LINHA NOVA em `sessions`
  // (novo sessions.id). Sem re-carimbá-lo aqui a linha nasceria com title null e:
  //   - o PRÓXIMO resume não acharia o apelido e cairia no título do transcript,
  //     trocando o endereço da filha sozinho;
  //   - activeSessionNames() (só olha `title` de sessões running) não veria o nome
  //     como ocupado e o próximo handoff poderia dar o MESMO apelido a outra filha;
  //   - o card do painel perderia o apelido.
  // 'manual' é o mesmo carimbo do spawn: impede o rename automático do Claude Code
  // de sobrescrever o endereço.
  db.prepare("UPDATE sessions SET title = ?, title_source = 'manual' WHERE id = ?").run(
    name,
    session.id,
  )
  const namedSession: Session = { ...session, title: name, titleSource: 'manual' }
  // Limpa só depois do spawn: se ele lançar, o próximo wake ainda reaplica.
  clearConversationHibernated(db, ccSessionId)

  if (delivered) {
    clearEndedByUser(handoff)
    // Quem re-aponta o child_session_id para a linha nova é o
    // adoptResumedConversation, dentro do transferLeadershipToResumed.
    transferLeadershipToResumed(priorSessionIds, namedSession, opts.origin ?? 'main')
    return {
      handoff: handoffStore.get(id) ?? handoff,
      session: namedSession,
      alreadyRunning: false,
    }
  }

  // Volta a running com a NOVA sessão-filha (startSession criou um novo
  // sessions.id). markRunning loga a transição via logEvent — e é ele que
  // RELINKA o handoff, sem o que a filha sumiria do painel.
  const updated = handoffStore.markRunning(id, namedSession.id)
  broadcast('handoff:updated', updated)
  // A filha também pode ser mãe: o que as linhas antigas lideravam vem junto, e
  // os wake_failed dela saem de novo (vale para handoffs:resume, adopt e relink).
  transferLeadershipToResumed(priorSessionIds, namedSession, opts.origin ?? 'main')
  return { handoff: updated, session: namedSession, alreadyRunning: false }
}

function codexChildId(handoff: Handoff | null): string | null {
  if (!handoff?.childSessionId) return null
  const row = getDb()
    .prepare('SELECT provider FROM sessions WHERE id = ?')
    .get(handoff.childSessionId) as { provider: AgentProviderId | null } | undefined
  return row?.provider === 'codex' ? handoff.childSessionId : null
}

// Retoma a filha de qualquer provedor. Síncrono no Claude, que relança pelo
// transcript; promessa no Codex, cuja conversa é aberta pelo app-server.
export function resumeChild(
  id: string,
  opts: Parameters<typeof resumeHandoffChild>[1] = {},
): ResumeHandoffChildResult | Promise<ResumeHandoffChildResult> {
  return codexChildId(handoffStore.get(id))
    ? resumeCodexHandoffChild(id, opts)
    : resumeHandoffChild(id, opts)
}

// A filha autônoma volta sempre no modo nativo, mesmo a que nasceu no terminal, com o
// apelido, o diretório e a permissão do handoff. A trava de edição é a do spawn.
// A que nasceu supervisionada (o bastão a abre sem handoffChild) volta como sessão
// comum e vinculada: o usuário responde às aprovações dela, e nenhum turno sai sozinho.
// `asChild` = a adoção e o re-vínculo, que transformam a conversa em filha autônoma.
export async function resumeCodexHandoffChild(
  id: string,
  opts: { kickoff?: string; origin?: ResumeOrigin; asChild?: true } = {},
): Promise<ResumeHandoffChildResult> {
  const linked = () => {
    const handoff = handoffStore.get(id)
    if (!handoff) throw new Error(`Handoff não encontrado: ${id}`)
    if (UNRESUMABLE_HANDOFF_STATUSES.has(handoff.status)) {
      throw new Error(`Não dá pra retomar um handoff com status ${handoff.status}.`)
    }
    const childId = codexChildId(handoff)
    if (!childId) throw new Error('Handoff não tem sessão-filha do Codex para retomar.')
    const liveId = codexConversationIds(childId).find((sid) => ptyManager.isRunning(sid))
    return { handoff, childId, liveId, delivered: handoff.status === 'done' }
  }
  const before = linked()
  const target = before.liveId
    ? null
    : await codexResumeTarget(before.childId, (sid) => ptyManager.isRunning(sid), 'workspace')
  // A busca espera o disco: o boot e a aba restaurada podem ter chegado juntos, e o
  // primeiro já subiu a filha. Daqui ao markRunning não há mais espera.
  const { handoff, childId, liveId, delivered } = linked()
  if (liveId || !target) {
    const row = getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(liveId) as SessionRow
    const session = { ...toSession(row), ...(nativeCodex(row.id) ? { codexNative: true } : {}) }
    if (delivered || row.id === childId) {
      return { handoff: clearEndedByUser(handoff), session, alreadyRunning: true }
    }
    const relinked = handoffStore.markRunning(id, row.id)
    broadcast('handoff:updated', relinked)
    return { handoff: relinked, session, alreadyRunning: true }
  }

  const permissionMode = permissionModeForHandoffMode(handoff.mode)
  const autonomous = opts.asChild || target.args.handoffChild
  const readOnly = permissionMode === 'plan' || target.args.permissionMode === 'plan'
  const session = spawnSession(
    {
      provider: 'codex',
      codexEffort: target.args.codexEffort,
      codexComplexity: target.args.codexComplexity,
      model: target.args.model ?? undefined,
      name: handoffStore.childAlias(childId) ?? target.row.title ?? undefined,
      repoId: handoff.targetRepoId,
      featureId: handoff.featureId ?? undefined,
      handoffId: id,
      ...(autonomous
        ? {
            codexNative: true,
            permissionMode: permissionMode as SpawnSessionInput['permissionMode'],
            systemPromptText: handoff.composedPrompt,
            handoffChild: true,
            initialPrompt: delivered ? undefined : opts.kickoff,
          }
        : {
            codexNative: target.args.codexNative,
            permissionMode: readOnly ? 'plan' : 'default',
          }),
    },
    canonicalDir(target.cwd),
    target,
  )
  if (delivered) clearEndedByUser(handoff)
  else broadcast('handoff:updated', handoffStore.markRunning(id, session.id))
  transferWhenConnected(target.prior, session, opts.origin ?? 'main')
  await nativeSessions.get(session.id)?.ready
  return { handoff: handoffStore.get(id) ?? handoff, session, alreadyRunning: false }
}

// Só a descoberta autenticada do MCP pode reassociar a equipe que a sessão lidera.
function transferWhenConnected(prior: string[], session: Session, origin: ResumeOrigin): void {
  if (!session.codexNative && getMcpRuntime()) trackCodexTerminalResume(session.id)
  void waitForBatonClient(session.id, () => ptyManager.isRunning(session.id))
    .then(() => transferLeadershipToResumed(prior, session, origin))
    .catch(() => console.warn('[Codex] A retomada não confirmou os vínculos de equipe.'))
}

// O handoff retomável de que esta conversa do Codex é filha. O par, por conversa,
// do findRelinkableHandoff.
function codexRelinkableHandoff(sessionId: string): string | null {
  const row = getDb()
    .prepare(
      `SELECT id, status FROM handoffs
        WHERE child_session_id IN (SELECT value FROM json_each(?))
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(JSON.stringify(codexConversationIds(sessionId))) as
    { id: string; status: HandoffStatus } | undefined
  return row && !UNRESUMABLE_HANDOFF_STATUSES.has(row.status) ? row.id : null
}

// Retomar é trazer a filha de volta: viva, ela não está mais "encerrada pelo
// usuário". Os ramos que passam por markRunning já limpam a marca no mesmo
// UPDATE; este cobre os que não passam (PTY ainda viva, handoff done).
function clearEndedByUser(handoff: Handoff): Handoff {
  if (handoff.endedByUserAt == null) return handoff
  const cleared = handoffStore.setEndedByUser(handoff.id, false)
  broadcast('handoff:updated', cleared)
  return cleared
}

// PTY viva do Pitwall com esta conversa, em qualquer linha de sessions (cada
// resume abre uma linha nova com o mesmo cc_session_id). A linha não acompanha
// /clear nem /resume dentro da TUI: se o índice diz que o pid daquela PTY está em
// outra conversa, ela não é desta, e reanexá-la mostraria a conversa errada.
export function findAliveByCc(ccSessionId: string): SessionRow | null {
  const rows = getDb()
    .prepare('SELECT * FROM sessions WHERE cc_session_id = ? ORDER BY started_at DESC')
    .all(ccSessionId) as SessionRow[]
  const running = rows.filter((row) => ptyManager.isRunning(row.id))
  if (running.length === 0) return null
  const index = buildSessionsFileIndex()
  return running.find((row) => !ptyMovedToOtherConversation(row.id, ccSessionId, index)) ?? null
}

function sessionIdsOfCc(ccSessionId: string): string[] {
  const rows = getDb()
    .prepare('SELECT id FROM sessions WHERE cc_session_id = ?')
    .all(ccSessionId) as Array<{ id: string }>
  return rows.map((row) => row.id)
}

// Kickoff do resume pelo PAINEL (Crew Dock): retomar a tarefa e reportar via MCP.
// Explícito no chamador — ver o comentário de opts.kickoff em resumeHandoffChild.
export function defaultResumeKickoff(id: string): string {
  return `Retome a tarefa do handoff (handoffId="${id}") de onde parou. Ao terminar, chame a MCP tool handoff_report com handoffId="${id}".`
}

// O vínculo mãe→filha mora SÓ em handoffs.child_session_id. Dado o cc_session_id
// que o usuário pediu pra retomar, descobre se ele é a filha de um handoff ainda
// vinculado e recuperável, ou já entregue (done volta como filha, sem reabrir).
// Dispensado CONTA: dispensar tira o card de vista, não
// desfaz o vínculo — sem relink, a filha dispensada voltava do resume como sessão
// comum (sem apelido, sem --settings) e reaparecia no nível de mãe. Quem foi
// SOLTO (release) não casa: o child_session_id foi zerado. O handoff mais recente
// da conversa decide (mesma ordem do getByChildSession). Consulta local (com
// getDb) pra não alargar a superfície do handoff-store.
function findRelinkableHandoff(ccSessionId: string): { id: string; status: HandoffStatus } | null {
  const row = getDb()
    .prepare(
      `SELECT h.id AS id, h.status AS status
         FROM handoffs h
         JOIN sessions s ON s.id = h.child_session_id
        WHERE s.cc_session_id = ?
        ORDER BY h.created_at DESC, h.rowid DESC
        LIMIT 1`,
    )
    .get(ccSessionId) as { id: string; status: string } | undefined
  if (!row) return null
  if (UNRESUMABLE_HANDOFF_STATUSES.has(row.status as HandoffStatus)) return null
  return { id: row.id, status: row.status as HandoffStatus }
}

let listenersAttached = false

// Só sessão de agente do Pitwall (linha em sessions com cc_session_id) de
// provider com menus na TUI ganha o espelho headless do tui-menu-watch.
function screenWatchTarget(ptyId: string): { ccSessionId: string } | null {
  const row = getDb()
    .prepare('SELECT cc_session_id, provider FROM sessions WHERE id = ?')
    .get(ptyId) as { cc_session_id: string | null; provider: AgentProviderId | null } | undefined
  if (!row?.cc_session_id || !providerSupportsTuiMenus(row.provider)) return null
  return { ccSessionId: row.cc_session_id }
}

// A medição não pode derrubar a resposta: as teclas já foram pra PTY.
function recordResponded(e: AttentionRespondedEvent): void {
  try {
    recordAttentionResponse({
      sessionId: e.sessionId,
      handoffId: handoffStore.getByChildSession(e.sessionId)?.id ?? null,
      menu: e.menu,
      action: e.action,
      waitedMs: e.menuSince != null ? e.at - e.menuSince : null,
      at: e.at,
    })
  } catch (err) {
    console.error('[attention] failed to record response', err)
  }
}

// Mesma conversa, sessions.id novo: os handoffs que as linhas antigas (sem
// PTY) lideravam passam a responder a esta, venha o resume de clique,
// send-prompt, wake da mãe ou boot. Sem isso o handoff_report da
// filha chegaria a um id morto.
export function transferLeadershipToResumed(
  priorSessionIds: string[],
  resumed: Session,
  origin: ResumeOrigin,
): void {
  const dead = priorSessionIds.filter((id) => !ptyManager.isRunning(id))
  for (const id of dead) {
    handoffStore.transferMother(id, resumed.id)
    // A resposta a um pedido aberto vai para quem perguntou/escalou: a retomada.
    requestStore.transferRequester(id, resumed.id)
  }
  // Filha de handoff encerrado e liderança terminal: a hierarquia é por conversa,
  // mas o fio, o quick look e o Desvincular leem os ponteiros do registro.
  const adopted = dead.length ? handoffStore.adoptResumedConversation(dead, resumed.id) : []
  for (const id of adopted) {
    const updated = handoffStore.get(id)
    if (updated) broadcast('handoff:updated', updated)
  }
  resumedHook(resumed, origin)
}

// Quem pediu o resume: o renderer (sessions:resume, a pane já é dele) ou o
// próprio main (handoffs:resume, adopt), que a pane dormindo não viu acontecer.
export type ResumeOrigin = 'renderer' | 'main'

// Conversa que voltou a ter PTY (resume spawnou). Injetável (padrão do
// setTurnEndedHook): quem reenvia os wakes perdidos precisa da tela, que mora no
// ipc/send-prompt; importá-lo daqui puxaria a fila inteira para este módulo.
let resumedHook: (session: Session, origin: ResumeOrigin) => void = () => {}

export function setResumedSessionHook(fn: (session: Session, origin: ResumeOrigin) => void): void {
  resumedHook = fn
}

// Corpo do sessions:resume, chamável pelo main (promoção a mãe relança a
// conversa sem as flags de filha).
export function resumeConversation(
  input: ResumeSessionInput,
  origin: ResumeOrigin = 'renderer',
  // Só do main ("Tornar mãe"): relança com estas flags em vez do default do resume
  // manual. Revalidadas pelas mesmas whitelists do wake.
  opts: { relaunchAs?: SpawnArgs | null } = {},
): ResumeSessionResult {
  const db = getDb()
  const repoId = input.repoId ?? null

  // Re-attach: a conversa já tem PTY viva (wake do main e clique no mesmo
  // instante, duas janelas, restore eager + ativação). Um segundo --resume do
  // mesmo id escreveria no mesmo JSONL com dois processos.
  const alive = findAliveByCc(input.ccSessionId)
  if (alive) return { session: toSession(alive), reattached: true }
  assertNotOpenElsewhere(input.ccSessionId)
  const priorSessionIds = sessionIdsOfCc(input.ccSessionId)

  // O vínculo com a feature vive na LINHA da sessão sendo retomada. Sem
  // recuperá-lo aqui, a sessão nova nascia com feature_id NULL e SEM o bloco
  // de contexto — e como retomar é o gesto mais comum, o loop nunca chegava.
  // Pega a linha mais recente com vínculo: retomas anteriores deixam linhas
  // antigas com o mesmo cc_session_id. "Sem feature" escolhido pelo usuário
  // (feature_id NULL + manual) também é vínculo: pular essa linha reabria a
  // feature antiga. A origem vem junto — sem ela o 'manual' virava NULL e o
  // resolvedor contínuo voltava a mexer, e o vínculo dele virava permanente.
  const featureRow = db
    .prepare(
      `SELECT feature_id, feature_source FROM sessions
        WHERE cc_session_id = ? AND (feature_id IS NOT NULL OR feature_source = ?)
        ORDER BY started_at DESC LIMIT 1`,
    )
    .get(input.ccSessionId, MANUAL_FEATURE_SOURCE) as
    | { feature_id: string | null; feature_source: string | null }
    | undefined
  const featureId = featureRow?.feature_id ?? null
  const featureSource = featureRow?.feature_source ?? null

  let cwd: string
  let defaultName: string
  if (repoId) {
    const repo = db
      .prepare('SELECT path, label FROM repos WHERE id = ?')
      .get(repoId) as RepoPathRow | undefined
    if (!repo) throw new Error(`repo not found: ${repoId}`)
    // Mesmo guard do spawn: repos.path legado relativo resolve contra o vault.
    const repoPath = resolveRepoPath(repo.path)
    assertRepoDirExists(repoPath)
    cwd = resolveFeatureWorktree(featureId, repoId) ?? repoPath
    defaultName = repo.label
  } else {
    cwd = resolveScratchDir()
    defaultName = QUICK_SESSION_NAME
  }
  if (!UUID_RE.test(input.ccSessionId)) {
    throw new Error(`invalid cc session id: ${input.ccSessionId}`)
  }

  // RELINK: se este cc_session_id é a filha de um handoff ainda vinculado, o
  // caminho genérico abaixo geraria um sessions.id novo que o handoff nunca
  // conheceria — child_session_id apontaria pra um id morto, a filha sumiria
  // do painel e voltaria SEM apelido e SEM --settings (parando de aceitar
  // mensagem da mãe, em silêncio), embora seguisse reportando pra ela.
  // Delegar ao resumeHandoffChild devolve alias + settings + permissões e faz o
  // markRunning re-apontar o vínculo. Sem match, segue o caminho normal.
  //
  // SEM kickoff de propósito: aqui quem retomou foi o USUÁRIO, pelo switcher.
  // Injetar o "retome a tarefa" faria a sessão começar a trabalhar sozinha sem
  // ninguém pedir. O relink de IDENTIDADE (apelido, --settings, markRunning)
  // acontece igual — o que não acontece é o disparo automático de trabalho.
  const linked = findRelinkableHandoff(input.ccSessionId)
  if (linked) {
    const resumed = resumeHandoffChild(linked.id, {
      cols: input.cols,
      rows: input.rows,
      origin,
    })
    return { session: resumed.session, reattached: resumed.alreadyRunning }
  }

  // Nome preferido: o já gravado no JSONL (custom/ai-title), senão o default.
  const transcript = findTranscriptPath(input.ccSessionId)
  const name = (transcript ? readTranscriptTitle(transcript) : null) || defaultName

  const command = resolveAgentCommand()
  // Sessão retomada também é mãe em potencial: ganha carimbo próprio.
  const internalSessionId = randomUUID()
  // O --resume não guarda as flags do spawn. Só o wake de uma hibernada as
  // reaplica: o usuário não pediu para a sessão sair, então ela volta como
  // estava (modo de permissão, modelo, denylist, --settings da filha). No
  // resume manual quem escolhe é o usuário, e as flags ficam no default. As
  // gravadas são revalidadas pelas whitelists: acordar não dá nada novo.
  // A fonte da verdade é sessions.hibernated_at, não o fromHibernation do
  // renderer: depois de um restart a pane volta dormant sem saber que hibernou.
  const spawned = latestSpawnArgs(db, input.ccSessionId)
  const fromHibernation = isConversationHibernated(db, input.ccSessionId)
  const relaunch = opts.relaunchAs ?? (fromHibernation ? spawned : null)
  const original = relaunchFlags(relaunch, getChildLearnedAllow())
  // Volta no diretório em que a conversa rodou, em qualquer resume: o claude
  // guarda o transcript por cwd, e o feature_id pode ter mudado depois do spawn
  // (o cwd recalculado pelo vínculo levaria a outro checkout e perderia a
  // conversa). Diretório removido: fica o recalculado.
  if (spawned?.cwd && spawned.cwd !== cwd) {
    if (isDirectory(spawned.cwd)) {
      cwd = spawned.cwd
    } else {
      console.warn(
        JSON.stringify({
          event: 'resume_spawn_cwd_missing',
          ccSessionId: input.ccSessionId,
          spawnCwd: spawned.cwd,
          cwd,
        }),
      )
    }
  }
  const innerCmd = getProvider(SESSION_PROVIDER).buildLaunch({
    command,
    sessionId: input.ccSessionId,
    resume: true,
    name,
    mcpConfigArg: mcpConfigArg(internalSessionId),
    model: original.model,
    effort: original.effort,
    advisorModel: original.advisorModel,
    permissionMode: original.permissionMode,
    // Arquivo NOVO a cada wake, carimbado com o id desta linha: o da sessão
    // anterior foi apagado no exit dela.
    settingsFilePath: sessionSettingsFile(
      internalSessionId,
      original.settings,
      original.disallowedTools,
    ),
    // Mesmo bloco do spawn (arquitetura + feature + loop), montado pela função
    // compartilhada — é isso que impede spawn e resume de divergirem de novo.
    systemPromptFilePath: writeSessionSystemPromptFile({
      repoId,
      featureId,
      systemPromptText: original.systemPromptText,
    }),
  })

  const session = startSession({
    id: internalSessionId,
    ccSessionId: input.ccSessionId,
    repoId,
    cwd,
    innerCmd,
    featureId,
    featureSource,
    cols: input.cols,
    rows: input.rows,
    // Copia o registro como está: um resume sem flags não pode apagar as do
    // spawn (latestSpawnArgs lê a linha mais recente). Só um spawn com flags
    // novas grava outras.
    spawnArgs: opts.relaunchAs ?? spawned,
  })
  // Limpa só depois do spawn: se ele lançar, o próximo wake ainda reaplica.
  clearConversationHibernated(db, input.ccSessionId)
  transferLeadershipToResumed(priorSessionIds, session, origin)
  return { session, reattached: false }
}

// A filha concluída dormiu: o handoff não muda, mas o card dela passa a
// "Dormindo" (childAsleep é derivado da sessão) e o painel precisa recarregar.
function announceAsleepChild(sessionId: string): void {
  try {
    const handoff = handoffStore.getByChildSession(sessionId)
    if (handoff?.childAsleep) broadcast('handoff:updated', handoff)
  } catch (err) {
    console.error('[hibernate] failed to announce the asleep child', err)
  }
}

// Um webContents.send por chunk de cada PTY disputava o renderer com o input;
// agora é no máximo um por sessão a cada janela.
const ptyData = createPtyDataCoalescer((e) => ptyDataRouter.send(e))

export function registerSessionIpc(): void {
  registerPtyDataRouterIpc()
  if (!listenersAttached) {
    tuiMenuWatch.attach(ptyManager, screenWatchTarget)
    tuiMenuWatch.on('responded', recordResponded)
    // Roda síncrono dentro do rescan: um throw aqui sairia pelo respond() com a
    // trava inflight armada e deixaria a sessão em 'busy' pra sempre.
    tuiMenuWatch.on('change', (sessionId: string) => {
      try {
        notifyCrewPermission(sessionId)
      } catch (err) {
        console.error('[attention] crew permission notify failed', err)
      }
    })
    ptyManager.on('data', (e) => {
      perfCount('pty:data.chars', e.data.length)
      ptyData.push(e.sessionId, e.data)
    })
    // Registrado antes do listener que anuncia o pty:exit (e o sessions:hibernated):
    // a cauda ainda na janela não pode chegar depois da saída.
    ptyManager.on('exit', (e) => {
      ptyData.flush(e.sessionId)
      ptyData.drop(e.sessionId)
    })
    scopeOomWatch.attach(ptyManager)
    const oomAutoResume = new OomAutoResume({
      ccOf: (id) =>
        (
          getDb().prepare('SELECT cc_session_id FROM sessions WHERE id = ?').get(id) as
            | { cc_session_id: string | null }
            | undefined
        )?.cc_session_id ?? null,
    })
    scopeOomWatch.on('oom', (e) => broadcast('sessions:oom', oomAutoResume.annotate(e)))
    ptyManager.on('exit', (e) => {
      const db = getDb()
      const startFailure = nativeStartFailures.get(e.sessionId)
      nativeStartFailures.delete(e.sessionId)
      db.prepare(
        "UPDATE sessions SET status = ?, ended_at = ? WHERE id = ? AND status = 'running'",
      ).run(e.exitCode === 0 ? 'exited' : 'crashed', Date.now(), e.sessionId)
      // Saiu pelo /exit da hibernação: o renderer precisa do evento ANTES do
      // pty:exit para virar a pane dormant em vez de fechá-la com o toast.
      const hibernated = getIdleHibernator()?.onExit(e.sessionId)
      if (hibernated) {
        // O hibernator já gravou antes do /exit; regravar cobre o exit que chegou
        // antes do beforeWrite. Falha aqui não pode impedir a pane de virar dormant.
        try {
          markHibernated(db, e.sessionId)
        } catch (err) {
          console.error('[hibernate] failed to persist hibernated state', err)
        }
        broadcast('sessions:hibernated', hibernated)
        if (hibernated.child) announceAsleepChild(e.sessionId)
      }
      const exit: PtyExitEvent = finishCodexTerminalResume(e.sessionId)
        ? { ...e, codexResumeInterrupted: true }
        : e
      broadcast('pty:exit', exit)

      // Limpa as imagens temporárias coladas/arrastadas nesta sessão — a CLI já
      // as anexou na entrega; o path injetado não serve depois do exit. Antes, o
      // flush dos rascunhos: a imagem colada ainda no debounce do renderer não
      // está no app.db e o sweep a apagaria. Vale também para a hibernada: a pane
      // dormant mantém o paneId, então o rascunho 'pane:<id>' (com o path) segue
      // no app.db e o sweep poupa a imagem que ele referencia.
      void sweepAfterDraftFlush(requestDraftFlush, () =>
        sweepImageTemps((name) => isSessionImageTempFile(name, e.sessionId)),
      )

      // Config MCP desta sessão (<userData>/mcp-sessions/<sessions.id>.json):
      // o e.sessionId é o próprio nome do arquivo. Contém o token — não fica
      // sobrando depois que a PTY morre.
      removeSessionMcpConfig(e.sessionId)
      // Settings da sessão (<userData>/session-settings/<sessions.id>.json): mesmo
      // ciclo de vida do mcp-config.
      removeSessionSettings(e.sessionId)

      // Para o watcher do transcript do Chat View desta sessão (evita leak de
      // chokidar/interval após a PTY morrer). No-op se ninguém estava observando.
      chatTranscriptService.unwatch(e.sessionId)
      chatTranscriptService.unwatchTail(e.sessionId)

      // Reconciliação do handoff: se a sessão-filha morreu (exit/crash) sem ter
      // reportado conclusão (status ainda vivo: 'running' OU 'needs_input'), o
      // handoff ficaria preso pra sempre. failIfRunning transiciona ambos→interrupted
      // (não sobrescreve done/rejected: a filha concluída que hiberna segue done).
      // Inclui needs_input: uma filha que perguntou e cuja PTY morreu de fato não
      // pode ficar órfã.
      try {
        const linkedHandoff = handoffStore.getByChildSession(e.sessionId)
        if (
          linkedHandoff &&
          (linkedHandoff.status === 'running' || linkedHandoff.status === 'needs_input')
        ) {
          // Encerrada pelo usuário: o motivo gravado é esse, e é ele que vai no
          // aviso à mãe — a filha não caiu, e a mãe não deve re-despachar.
          const reconciled = handoffStore.failIfRunning(
            linkedHandoff.id,
            linkedHandoff.endedByUserAt != null
              ? handoffStore.ENDED_BY_USER_ERROR
              : startFailure
                ? `A sessão-filha do Codex não iniciou: ${startFailure}`
                : `Sessão-filha encerrou (${e.exitCode === 0 ? 'exit' : 'crash'}) sem chamar handoff_report.`,
          )
          if (reconciled) {
            broadcast('handoff:updated', reconciled)
            void wakeMotherFor(reconciled.id, 'interrupted')
          }
        }
      } catch (err) {
        console.error('[sessions] handoff reconciliation on exit failed:', err)
      }

      // Scheduled Jobs NÃO capturam mais aqui: o runner headless (`claude -p`)
      // finaliza a JobRun direto pelo stdout, sem PTY. Este handler segue só para
      // sessões interativas (handoff/memória). Ver services/job-runner.ts.

      // Fase 8: sempre dispara o serviço de memória no exit. Ele resolve a feature
      // (manual > por-branch > fuzzy > auto-cria), persiste sessions.feature_id e
      // sintetiza — com guarda de atividade própria. featureId null => auto-resolver.
      try {
        const link = db
          .prepare(
            'SELECT feature_id, feature_source, cc_session_id, repo_id FROM sessions WHERE id = ?',
          )
          .get(e.sessionId) as
          | {
              feature_id: string | null
              feature_source: string | null
              cc_session_id: string | null
              repo_id: string | null
            }
          | undefined
        // "Sem feature" escolhido pelo usuário (manual + NULL) vence a heurística
        // do exit: sem isso o auto-registro revincularia por branch/fuzzy ou
        // criaria um rascunho para a frente que ele recusou.
        const declined = link?.feature_source === MANUAL_FEATURE_SOURCE && !link.feature_id
        // Sessão avulsa (repo_id null) fica fora da síntese de features — a
        // assinatura de onSessionExit exige repoId string (resolve por repo/branch).
        if (link && link.repo_id && !declined) {
          featureMemory.onSessionExit({
            sessionId: e.sessionId,
            ccSessionId: link.cc_session_id,
            repoId: link.repo_id,
            featureId: link.feature_id,
          })
        }
      } catch (err) {
        console.error('[sessions] feature synth trigger failed:', err)
      }

      // Fim do loop: reexporta o `.pitwall/loop-<slug>.md` da feature tocada, pra
      // o estado ficar legível a partir do repo (sem o app aberto).
      //
      // O feature_id é RELIDO do banco em vez de reaproveitar o `link` acima:
      // onSessionExit acabou de resolver a feature (vínculo por branch, fuzzy ou
      // auto-criação) e persistiu sessions.feature_id — uma sessão que entrou sem
      // vínculo só tem o id AGORA. A síntese (Stage 1/2) roda depois, assíncrona;
      // o que interessa ao doc é o loop (pulso/ledger/métricas) que a sessão já
      // escreveu enquanto rodava.
      try {
        const linked = db.prepare('SELECT feature_id FROM sessions WHERE id = ?').get(e.sessionId) as
          | { feature_id: string | null }
          | undefined
        if (linked?.feature_id) {
          void exportLoopDoc(linked.feature_id).catch((err) => {
            console.error('[sessions] loop export failed:', err)
          })
        }
      } catch (err) {
        console.error('[sessions] loop export trigger failed:', err)
      }
    })
    listenersAttached = true
  }

  ipcMain.handle('sessions:codex-models', codexModels)
  ipcMain.handle('sessions:codex-native-state', (_e, id: string) => nativeCodex(id)?.state ?? null)
  ipcMain.handle('sessions:codex-send', (_e, id: string, text: string) =>
    requireNativeCodex(id).send(z.string().min(1).max(256_000).parse(text)),
  )
  ipcMain.handle('sessions:codex-interrupt', (_e, id: string) => requireNativeCodex(id).interrupt())
  ipcMain.handle('sessions:codex-answer', (_e, id: string, key: string, decision: unknown) =>
    requireNativeCodex(id).answer(key, z.enum(['accept', 'decline']).parse(decision)),
  )
  ipcMain.handle('sessions:codex-messages', (_e, id: string) => readCodexMessages(id))
  ipcMain.handle('sessions:codex-history', () => codexHistory((id) => ptyManager.isRunning(id)))
  const resumingCodex = new Set<string>()
  ipcMain.handle('sessions:resume-codex', async (_e, id: string, source?: 'workspace') => {
    if (resumingCodex.has(id)) throw new Error('Retomada em andamento.')
    resumingCodex.add(id)
    try {
      // Filha de handoff volta como filha, e a que o boot já subiu é reaproveitada.
      const handoffId = codexRelinkableHandoff(id)
      if (handoffId) {
        return (await resumeCodexHandoffChild(handoffId, { origin: 'renderer' })).session
      }
      const target = await codexResumeTarget(id, (sid) => ptyManager.isRunning(sid), source)
      const { row, args, cwd, prior } = target
      const session = spawnSession(
        {
          provider: 'codex',
          codexNative: args.codexNative,
          codexEffort: args.codexEffort,
          name: row.title ?? undefined,
          repoId: row.repo_id,
          featureId: row.feature_id ?? undefined,
          permissionMode: args.permissionMode === 'plan' || args.handoffChild ? 'plan' : 'default',
          model: args.model ?? undefined,
          handoffChild: args.handoffChild,
        },
        cwd,
        target,
      )
      if (session.codexNative) await nativeSessions.get(session.id)?.ready
      // Abra o terminal já, para que o usuário possa responder a confiança/login.
      transferWhenConnected(prior, session, 'renderer')
      return session
    } finally {
      resumingCodex.delete(id)
    }
  })
  // Corpo extraído para o módulo (spawnSession) — chamável sem renderer.
  ipcMain.handle('sessions:spawn', async (_e, input: SpawnSessionInput) => {
    const session = spawnSession(input)
    if (session.codexNative) await nativeSessions.get(session.id)?.ready
    return session
  })

  // Registra a impl do seam usado pelo MCP (session_handoff spawna a filha DIRETO
  // no main, sem passar pelo renderer). O seam existe só pra quebrar o ciclo
  // mcp/tools → ipc/sessions → mcp/server → mcp/tools.
  setSpawnHandoffChild((input) =>
    spawnSession({
      repoId: input.repoId,
      name: input.name,
      featureId: input.featureId ?? undefined,
      initialPrompt: input.initialPrompt,
      systemPromptText: input.systemPromptText,
      permissionMode: (input.permissionMode ?? undefined) as SpawnSessionInput['permissionMode'],
      handoffChild: true,
      handoffId: input.handoffId,
      provider: input.provider,
      // Só o app-server recebe mensagem da mãe sem teclado; no terminal, um Enter
      // poderia aprovar um comando.
      codexNative: input.provider === 'codex',
      codexComplexity: input.complexity,
      model: input.codexModel,
    }),
  )

  ipcMain.handle('sessions:resume', (_e, input: ResumeSessionInput): ResumeSessionResult =>
    resumeConversation(input),
  )

  ipcMain.handle('sessions:is-resumable', (_e, ccSessionId: string): boolean => {
    return findTranscriptPath(ccSessionId) !== null
  })

  ipcMain.handle('sessions:current-ids', (_e, sessionIds: unknown): string[] =>
    Array.isArray(sessionIds)
      ? currentSessionIds(
          getDb(),
          sessionIds.filter((id): id is string => typeof id === 'string'),
        )
      : [],
  )

  // Gate de UI: um handoff interrompido só é retomável se o transcript da filha
  // ainda existe no disco. Resolve o cc_session_id internamente (o renderer só tem
  // o childSessionId interno) e reusa findTranscriptPath — mesmo gate do resume.
  ipcMain.handle('handoffs:is-resumable', (_e, id: string): boolean => {
    const handoff = handoffStore.get(id)
    if (!handoff || handoff.status !== 'interrupted' || !handoff.childSessionId) return false
    if (codexChildId(handoff)) return handoff.resumable
    const childRow = getDb()
      .prepare('SELECT cc_session_id FROM sessions WHERE id = ?')
      .get(handoff.childSessionId) as { cc_session_id: string | null } | undefined
    const ccSessionId = childRow?.cc_session_id
    if (!ccSessionId || !UUID_RE.test(ccSessionId)) return false
    return findTranscriptPath(ccSessionId) !== null
  })

  // Retomar a sessão-filha de um handoff: wrapper fino sobre resumeChild. Devolve o
  // handoff atualizado, como antes.
  ipcMain.handle('handoffs:resume', (_e, id: string): Handoff | Promise<Handoff> => {
    const resumed = resumeChild(id, { kickoff: defaultResumeKickoff(id) })
    return resumed instanceof Promise ? resumed.then((r) => r.handoff) : resumed.handoff
  })

  // Acordar a filha concluída que dorme: o mesmo relance, sem kickoff (o trabalho
  // foi entregue; ela volta esperando). Devolve a sessão acordada para o renderer
  // abrir a aba dela. Já viva, devolve a que existe.
  ipcMain.handle('handoffs:wake-child', (_e, id: string) => {
    const woken = ({ handoff, session }: ResumeHandoffChildResult): WokenHandoffChild => ({
      handoff,
      sessionId: session.id,
    })
    const resumed = resumeChild(id)
    return resumed instanceof Promise ? resumed.then(woken) : woken(resumed)
  })
  // A mãe acorda pelo MCP (handoff_message), sem aba: a filha volta em 2º plano.
  setWakeHandoffChild((id) => {
    const resumed = resumeChild(id)
    return resumed instanceof Promise ? resumed.then((r) => r.session) : resumed.session
  })

  ipcMain.handle('sessions:list-by-repo', async (_e, repoId: string): Promise<SessionSummary[]> => {
    const db = getDb()
    // Uma mesma cc_session_id pode ter VÁRIAS linhas (cada resume abre outra), e
    // o DISTINCT de antes escondia id/feature_id. Pegamos a linha mais recente
    // como representante — e o vínculo com a feature da primeira linha que o
    // tiver, pra retomada de sessão antiga não perder a marca da frente.
    const rows = db
      .prepare(
        `SELECT id, cc_session_id, title, feature_id FROM sessions
          WHERE repo_id = ? AND cc_session_id IS NOT NULL ORDER BY started_at DESC`,
      )
      .all(repoId) as {
      id: string
      cc_session_id: string
      title: string | null
      feature_id: string | null
    }[]

    const byCcId = new Map<string, (typeof rows)[number]>()
    for (const row of rows) {
      const seen = byCcId.get(row.cc_session_id)
      if (!seen) {
        byCcId.set(row.cc_session_id, row)
        continue
      }
      // Linha mais nova pode ter nascido sem título/vínculo: herda das antigas.
      if (!seen.feature_id && row.feature_id) seen.feature_id = row.feature_id
      if (!seen.title && row.title) seen.title = row.title
    }

    const liveIndex = await buildSessionsFileIndexAsync()
    const summaries: SessionSummary[] = []

    for (const row of byCcId.values()) {
      const ccSessionId = row.cc_session_id
      const transcript = findTranscriptPath(ccSessionId)
      if (!transcript) continue // sem transcript real — spawn vazio, descarta.

      const indexed = liveIndex.get(ccSessionId)
      const isLive = !!indexed && isPidAlive(indexed.pid)

      let name: string | null
      let lastActivityAt: number | null
      let status: SessionSummary['status']

      if (isLive) {
        name = indexed.name ?? readTranscriptTitle(transcript) ?? row.title
        lastActivityAt = indexed.updatedAt
        const mapped = mapStatus(indexed.status)
        status = mapped === 'starting' || mapped === 'ended' ? 'idle' : mapped
      } else {
        name = readTranscriptTitle(transcript) ?? row.title
        try {
          lastActivityAt = statSync(transcript).mtimeMs
        } catch {
          lastActivityAt = null
        }
        status = 'ended'
      }

      summaries.push({
        id: row.id,
        ccSessionId,
        featureId: row.feature_id,
        name,
        title: row.title,
        status,
        lastActivityAt,
        isLive,
      })
    }

    summaries.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
    return summaries
  })

  // Sessões de uma feature, da mais recente pra mais antiga. Dá ao painel da
  // feature o histórico de trabalho e o cc_session_id que o `sessions:resume`
  // consome. `isLive` vem do ptyManager (PTY viva NESTE app), não do banco:
  // status='running' sobrevive a um crash do app e mentiria.
  ipcMain.handle(
    'sessions:list-by-feature',
    (_e, featureId: string): FeatureSessionSummary[] => {
      const rows = getDb()
        .prepare(
          `SELECT id, repo_id, cc_session_id, title, title_source, status, started_at, ended_at
             FROM sessions WHERE feature_id = ? ORDER BY started_at DESC`,
        )
        .all(featureId) as Omit<SessionRow, 'pane_id'>[]

      const live = new Set(ptyManager.runningIds())
      // Mãe de cada filha: o handoff mais recente em que ela é a filha atual
      // (o bastão da mãe reescreve mother_session_id, então é a mãe de agora).
      const mothers = new Map(
        (
          getDb()
            .prepare(
              `SELECT child_session_id, mother_session_id FROM handoffs
                WHERE child_session_id IN (SELECT value FROM json_each(?))
                  AND mother_session_id IS NOT NULL
                ORDER BY created_at`,
            )
            .all(JSON.stringify(rows.map((r) => r.id))) as Array<{
            child_session_id: string
            mother_session_id: string
          }>
        ).map((h) => [h.child_session_id, h.mother_session_id]),
      )
      return rows.map((row) => ({
        motherSessionId: mothers.get(row.id) ?? null,
        id: row.id,
        ccSessionId: row.cc_session_id,
        repoId: row.repo_id,
        // O DB só tem título quando houve rename; senão o nome real está no
        // transcript. Sem o fallback a lista fica cheia de linhas sem rótulo.
        title: row.title ?? transcriptTitleOrNull(row.cc_session_id),
        titleSource: row.title_source,
        status: row.status,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        isLive: live.has(row.id),
      }))
    },
  )

  // O índice reverso sessão → feature do renderer numa chamada só. Antes ele saía de
  // um list-by-feature por feature, e cada um lia o título de toda sessão sem nome
  // no transcript, que o índice nem usa.
  ipcMain.handle('sessions:list-feature-index', (): SessionFeatureLink[] => {
    const rows = getDb()
      .prepare(
        `SELECT id, feature_id, cc_session_id FROM sessions
          WHERE feature_id IS NOT NULL ORDER BY started_at DESC`,
      )
      .all() as Array<{ id: string; feature_id: string; cc_session_id: string | null }>
    return rows.map((r) => ({ id: r.id, featureId: r.feature_id, ccSessionId: r.cc_session_id }))
  })

  ipcMain.handle('sessions:list-live-global', async (): Promise<LiveSessionInfo[]> => {
    const db = getDb()
    const liveIndex = await buildSessionsFileIndexAsync()
    const out: LiveSessionInfo[] = []

    // runningIds() = sessions.id (UUID) das PTYs vivas neste app. Para cada uma,
    // LEFT JOIN sessions→repos→projects — sessão avulsa (repo_id null) vem com
    // as colunas do repo/projeto nulas e vira repo: null no LiveSessionInfo.
    const liveRow = db.prepare(
      `SELECT
             s.cc_session_id AS cc_session_id,
             s.provider AS provider,
             s.title AS session_title,
             s.title_source AS session_title_source,
             s.auto_title AS session_auto_title,
             s.auto_title_source AS session_auto_title_source,
             r.id AS repo_id, r.project_id AS repo_project_id, r.label AS repo_label,
             r.path AS repo_path, r.role AS repo_role, r.link_kind AS repo_link_kind,
             r.source AS repo_source, r.position AS repo_position, r.created_at AS repo_created_at,
             p.name AS project_name, p.icon AS project_icon, p.color AS project_color
           FROM sessions s
           LEFT JOIN repos r ON r.id = s.repo_id
           LEFT JOIN projects p ON p.id = r.project_id
           WHERE s.id = ?`,
    )
    for (const sessionId of ptyManager.runningIds()) {
      const row = liveRow.get(sessionId) as
        | (Omit<LiveSessionJoinRow, 'cc_session_id'> & {
            cc_session_id: string | null
            provider: AgentProviderId | null
          })
        | undefined

      if (!row) continue
      // Sem id nativo (Codex): status pela PTY, chaveada pelo sessions.id.
      if (!row.cc_session_id) {
        out.push(livePtySessionInfo(sessionId, row))
        continue
      }
      const ccSessionId = row.cc_session_id

      const { repo, projectName, projectIcon, projectColor } = mapLiveSessionRepo({
        ...row,
        cc_session_id: ccSessionId,
      })

      const transcript = findTranscriptPath(ccSessionId)
      const indexed = liveIndex.get(ccSessionId)
      const isLive = !!indexed && isPidAlive(indexed.pid)

      let status: LiveSessionInfo['status']
      let name: string | null
      let lastActivityAt: number | null
      if (isLive) {
        status = mapStatus(indexed!.status)
        name = indexed!.name ?? (transcript ? readTranscriptTitle(transcript) : null) ?? row.session_title
        lastActivityAt = indexed!.updatedAt
      } else {
        // A PTY está viva (runningIds): sem session file é trust/subindo, nunca encerrada.
        status = unregisteredPtyStatus(sessionId)
        name = (transcript ? readTranscriptTitle(transcript) : null) ?? row.session_title
        lastActivityAt = null
      }

      let title: string | null = null
      let lastText: string | null = null
      let tokens: LiveSessionInfo['tokens']
      if (transcript) {
        const tail = await readTail(transcript)
        if (tail) {
          const enrichment = deriveEnrichment(tail)
          title = enrichment.title
          lastText = enrichment.lastText
          tokens = enrichment.tokens
        }
      }

      // Rename manual do usuário vence o título derivado do transcript — chips
      // e panes re-attachados exibem o nome escolhido, não o automático do CC.
      if (row.session_title_source === 'manual' && row.session_title) {
        title = row.session_title
      }

      out.push({
        id: sessionId,
        ccSessionId,
        name,
        title,
        status,
        repo,
        projectName,
        projectIcon,
        projectColor,
        lastActivityAt,
        lastText,
        tokens,
        isResumable: transcript !== null,
        titleSource: row.session_title_source,
        attentionReason: attentionReasonForPty(sessionId, status),
        cwd: isLive ? indexed!.cwd : null,
        provider: row.provider ?? 'claude',
        autoTitle: row.session_auto_title ?? null,
        autoTitleSource: row.session_auto_title_source ?? null,
      })
    }

    out.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
    return out
  })

  // Histórico global de sessões ENCERRADAS (filtro "Encerradas" do switcher):
  // linhas do DB sem PTY viva, dedup por cc_session_id (a mais recente vence) e
  // só com transcript no disco — sem transcript não há o que retomar nem exibir
  // (mesmo gate do sessions:list-by-repo). Todas as entradas são retomáveis.
  ipcMain.handle('sessions:list-ended-global', (): LiveSessionInfo[] => {
    const db = getDb()

    // ccSessionIds com PTY viva neste app: uma sessão retomada deixa linhas
    // antigas 'exited' no DB — não podem aparecer como encerradas de novo.
    const liveCc = new Set<string>()
    const ccOf = db.prepare('SELECT cc_session_id FROM sessions WHERE id = ?')
    for (const sessionId of ptyManager.runningIds()) {
      const row = ccOf.get(sessionId) as { cc_session_id: string | null } | undefined
      if (row?.cc_session_id) liveCc.add(row.cc_session_id)
    }

    const rows = db
      .prepare(
        `SELECT
           s.id AS session_id,
           s.cc_session_id AS cc_session_id,
           s.title AS session_title,
           s.title_source AS session_title_source,
           s.auto_title AS session_auto_title,
           s.auto_title_source AS session_auto_title_source,
           s.ended_at AS ended_at,
           r.id AS repo_id, r.project_id AS repo_project_id, r.label AS repo_label,
           r.path AS repo_path, r.role AS repo_role, r.link_kind AS repo_link_kind,
           r.source AS repo_source, r.position AS repo_position, r.created_at AS repo_created_at,
           p.name AS project_name, p.icon AS project_icon, p.color AS project_color
         FROM sessions s
         LEFT JOIN repos r ON r.id = s.repo_id
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE s.cc_session_id IS NOT NULL AND s.status != 'running'
         ORDER BY s.ended_at DESC
         LIMIT 200`,
      )
      .all() as (LiveSessionJoinRow & { session_id: string; ended_at: number | null })[]

    const seen = new Set<string>()
    const out: LiveSessionInfo[] = []
    for (const row of rows) {
      if (seen.has(row.cc_session_id) || liveCc.has(row.cc_session_id)) continue
      seen.add(row.cc_session_id)
      const transcript = findTranscriptPath(row.cc_session_id)
      if (!transcript) continue // spawn que nunca conversou — descarta.
      const { repo, projectName, projectIcon, projectColor } = mapLiveSessionRepo(row)
      out.push({
        id: row.session_id,
        ccSessionId: row.cc_session_id,
        name: readTranscriptTitle(transcript) ?? row.session_title,
        title: row.session_title_source === 'manual' ? row.session_title : null,
        status: 'ended',
        repo,
        projectName,
        projectIcon,
        projectColor,
        lastActivityAt: row.ended_at,
        lastText: null,
        isResumable: true,
        titleSource: row.session_title_source,
        autoTitle: row.session_auto_title ?? null,
        autoTitleSource: row.session_auto_title_source ?? null,
      })
      if (out.length >= 50) break
    }
    return out
  })

  // Resposta inline da fila de atenção (sem abrir o terminal): o main re-parseia
  // a tela e recusa se o menu mudou desde o que o usuário viu.
  ipcMain.handle('sessions:attention-menu', (_e, sessionId: unknown) =>
    tuiMenuWatch.snapshot(attentionSessionSchema.parse(sessionId)),
  )
  ipcMain.handle('sessions:attention-respond', (_e, input: unknown) =>
    tuiMenuWatch.respond(attentionRespondSchema.parse(input)),
  )
  ipcMain.handle('sessions:attention-debug', () => ({
    ...tuiMenuWatch.counters(),
    ...chatFallbackCounters(),
  }))
  ipcMain.handle('sessions:scope-stats', () => scopeOomWatch.stats())

  // O replay do Terminal assume que todo byte do backlog já foi entregue antes
  // da resposta. Por isso ela não é o retorno de um invoke (que ultrapassava os
  // pty:data já enfileirados quando o renderer estava atrasado, e o replay os
  // escrevia de novo): sai por sender.send, na mesma fila ordenada deles.
  ipcMain.on('sessions:get-backlog', (e, requestId: unknown, sessionId: unknown) => {
    if (e.sender.isDestroyed()) return
    if (typeof requestId !== 'string' || typeof sessionId !== 'string') return
    let reply: BacklogReply
    try {
      // O que ficasse na janela do coalescer chegaria depois e duplicaria na tela.
      ptyData.flush(sessionId)
      reply = { requestId, backlog: ptyManager.getBacklog(sessionId) }
    } catch (err) {
      reply = { requestId, error: err instanceof Error ? err.message : String(err) }
    }
    perfOut('sessions:backlog')
    e.sender.send('sessions:backlog', reply)
  })

  ipcMain.handle('sessions:write', (_e, sessionId: string, data: string) => {
    // Com o /exit da hibernação já escrito, o texto vai para a fila e chega na
    // sessão acordada; escrito aqui, cairia num claude saindo.
    if (getIdleHibernator()?.onUserInput(sessionId, data)) return
    ptyManager.write(sessionId, data)
  })

  ipcMain.handle(
    'sessions:save-image',
    (_e, sessionId: string, bytes: ArrayBuffer | Uint8Array, mime: string): string =>
      saveImageTemp(sessionId, bytes, mime),
  )


  ipcMain.handle('sessions:resize', (_e, sessionId: string, cols: number, rows: number) => {
    ptyManager.resize(sessionId, cols, rows)
  })

  ipcMain.handle('sessions:kill', (_e, sessionId: string) => {
    finishCodexTerminalResume(sessionId)
    ptyManager.kill(sessionId)
    getDb()
      .prepare(
        "UPDATE sessions SET status = 'closed_by_user', ended_at = ? WHERE id = ? AND status = 'running'",
      )
      .run(Date.now(), sessionId)
  })

  ipcMain.handle('sessions:rename', (_e, sessionId: string, title: string) => {
    // Rename via UI é sempre manual: marca a origem pra exibição nunca mais ser
    // sobrescrita pelo nome automático do Claude Code. Limpar o título volta a auto.
    // O broadcast atualiza a lista viva do renderer (barra, Ctrl+K) sem refetch.
    const saved = setSessionManualTitle(sessionId, title)
    const event: SessionRenamedEvent = { sessionId, title: saved }
    broadcast('session:renamed', event)
  })

  // Vincular/trocar a frente de uma sessão JÁ EM CURSO — o momento em que a
  // pessoa percebe a qual frente o trabalho pertence é no meio dele, não antes
  // (diálogo de spawn) nem depois (heurística de fim de sessão). `null` desfaz.
  ipcMain.handle('sessions:set-feature', (_e, sessionId: string, featureId: string | null) => {
    // Escolha do usuário (inclusive "sem feature" e confirmar a mesma): gravada
    // como manual, a resolução contínua não mexe mais nesta sessão — nem após
    // reiniciar o app.
    const db = getDb()
    const before = db.prepare('SELECT feature_id FROM sessions WHERE id = ?').get(sessionId) as
      | { feature_id: string | null }
      | undefined
    db.prepare('UPDATE sessions SET feature_id = ?, feature_source = ? WHERE id = ?').run(
      featureId,
      MANUAL_FEATURE_SOURCE,
      sessionId,
    )
    broadcast('session:feature-changed', { sessionId, featureId })
    if ((before?.feature_id ?? null) !== featureId) {
      forgetSessionPositions(sessionId)
      broadcast('canvas:updated', { scope: null })
    }
  })

  ipcMain.handle('sessions:list', () => {
    const rows = getDb()
      .prepare('SELECT * FROM sessions ORDER BY started_at DESC')
      .all() as SessionRow[]
    return rows.map(toSession)
  })

  ipcMain.handle('session:activity:watch', (_e, ccSessionId: string) => {
    sessionActivityService.watch(ccSessionId)
  })

  ipcMain.handle('session:activity:unwatch', (_e, ccSessionId: string) => {
    sessionActivityService.unwatch(ccSessionId)
  })

  ipcMain.handle('session:activity:watch-global', () => {
    sessionActivityService.watchGlobal()
  })

  ipcMain.handle('session:activity:unwatch-global', () => {
    sessionActivityService.unwatchGlobal()
  })

  // Sinal leve renderer→main: qual sessão está no pane ativo/visível (null = nenhuma
  // ou fora da área de projetos). Consumido pela supressão de notificação.
  ipcMain.handle('sessions:renderer-focus', (_e, ccSessionId: string | null) => {
    setRendererFocusedSession(typeof ccSessionId === 'string' ? ccSessionId : null)
  })

  // ===== Chat View (Fase 5a): leitura/observação do transcript JSONL =====
  // O renderer só tem o sessionId INTERNO (sessions.id); resolvemos o cc_session_id
  // (id da sessão Claude Code) aqui — é ele que acha o transcript no disco.
  const resolveCcSessionId = (sessionId: string): string | null => {
    const row = getDb()
      .prepare('SELECT cc_session_id FROM sessions WHERE id = ?')
      .get(sessionId) as { cc_session_id: string | null } | undefined
    return row?.cc_session_id ?? null
  }

  ipcMain.handle('chat:get-transcript', async (_e, sessionId: string): Promise<ChatTranscript> => {
    const snap = await chatTranscriptService.snapshot(sessionId, resolveCcSessionId(sessionId))
    return {
      sessionId,
      ccSessionId: snap.ccSessionId,
      path: snap.path,
      mtimeMs: snap.mtimeMs,
      messages: snap.messages,
      lastPlanFilePath: snap.lastPlanFilePath,
      rev: snap.rev,
    }
  })

  // Lê um arquivo de PLANO por path (read-only), pro card de aprovação pendente.
  // Segurança: o path vem do renderer — só aceitamos arquivos cujo realpath
  // (symlinks/.. resolvidos) esteja DENTRO de ~/.claude/plans/. Qualquer coisa
  // fora, inexistente ou ilegível → null (a UI cai no placeholder).
  ipcMain.handle('chat:note-fallback', (_e, input: unknown) => {
    const { kind, reason } = chatFallbackSchema.parse(input)
    noteChatFallback(kind, reason)
  })

  ipcMain.handle('chat:read-plan-file', async (_e, filePath: string): Promise<string | null> => {
    if (typeof filePath !== 'string' || !filePath) return null
    try {
      const plansDir = await realpath(join(homedir(), '.claude', 'plans'))
      const expanded = filePath.startsWith('~/') ? join(homedir(), filePath.slice(2)) : filePath
      const resolved = await realpath(expanded)
      if (!resolved.startsWith(plansDir + sep)) return null
      return await readFile(resolved, 'utf8')
    } catch {
      return null
    }
  })

  ipcMain.handle('chat:watch', (e, sessionId: string) => {
    chatTranscriptService.watch(sessionId, resolveCcSessionId(sessionId), e.sender)
  })

  ipcMain.handle('chat:unwatch', (e, sessionId: string) => {
    chatTranscriptService.unwatch(sessionId, e.sender.id)
  })

  ipcMain.handle('chat:watch-tail', (_e, sessionId: string) => {
    chatTranscriptService.watchTail(sessionId, resolveCcSessionId(sessionId))
  })

  ipcMain.handle('chat:unwatch-tail', (_e, sessionId: string) => {
    chatTranscriptService.unwatchTail(sessionId)
  })
}
