// Flags do spawn de uma sessão, gravadas em sessions.spawn_args (migration 061) e
// reaplicadas no resume da mesma conversa. Guarda os valores já resolvidos; quem
// relança passa de novo pelas whitelists (resolve*), como o spawn.
import type Database from 'better-sqlite3'
import { parseComplexity, type Complexity } from './codex-routing'
import type { SessionSettings } from './session-settings'
import {
  handoffChildSettings,
  resolveAdvisor,
  resolveDisallowedTools,
  resolveEffort,
  resolveModel,
  resolvePermissionMode,
} from './spawn-flags'

export interface SpawnArgs {
  codexNative?: true
  codexEffort?: string
  codexComplexity?: Complexity
  model: string | null
  effort: string | null
  advisorModel: string | null
  permissionMode: string | null
  disallowedTools: string[] | null
  // Texto livre do chamador (briefing do handoff, instruções da mãe). O bloco de
  // arquitetura/feature é remontado no resume, não guardado.
  systemPromptText: string | null
  // Filha de handoff: relança com o --settings dela.
  handoffChild: boolean
  // Diretório efetivo do spawn, carimbado pelo startSession (quem chama não passa).
  cwd?: string | null
}

export interface RelaunchFlags {
  model: string | null
  effort: string | null
  advisorModel: string | null
  permissionMode: string | null
  disallowedTools: string[] | null
  // Base do arquivo de --settings (a política da filha); a denylist vai junto no
  // mesmo arquivo, nunca no argv.
  settings: SessionSettings | null
  systemPromptText: string | null
}

const NO_FLAGS: RelaunchFlags = {
  model: null,
  effort: null,
  advisorModel: null,
  permissionMode: null,
  disallowedTools: null,
  settings: null,
  systemPromptText: null,
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

export function parseSpawnArgs(raw: string | null): SpawnArgs | null {
  if (!raw) return null
  let o: unknown
  try {
    o = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof o !== 'object' || o === null) return null
  const r = o as Record<string, unknown>
  const codexEffort = str(r.codexEffort)
  const codexComplexity = parseComplexity(r.codexComplexity)
  return {
    ...(r.codexNative === true ? { codexNative: true } : {}),
    ...(codexEffort ? { codexEffort } : {}),
    ...(codexComplexity ? { codexComplexity } : {}),
    model: str(r.model),
    effort: str(r.effort),
    advisorModel: str(r.advisorModel),
    permissionMode: str(r.permissionMode),
    disallowedTools: Array.isArray(r.disallowedTools)
      ? r.disallowedTools.filter((t): t is string => typeof t === 'string' && t.length > 0)
      : null,
    systemPromptText: str(r.systemPromptText),
    handoffChild: r.handoffChild === true,
    cwd: str(r.cwd),
  }
}

// Linha mais recente da conversa com flags gravadas (cada resume abre uma linha).
export function latestSpawnArgs(db: Database.Database, ccSessionId: string): SpawnArgs | null {
  const row = db
    .prepare(
      `SELECT spawn_args FROM sessions
        WHERE cc_session_id = ? AND spawn_args IS NOT NULL
        ORDER BY started_at DESC LIMIT 1`,
    )
    .get(ccSessionId) as { spawn_args: string } | undefined
  return parseSpawnArgs(row?.spawn_args ?? null)
}

// Flags do relançamento, revalidadas como no spawn. Sem registro (sessão de antes
// da 061, ou nunca spawnada pelo Pitwall), relança como antes: sem flags.
// `learnedAllow`: regras do "Sempre permitir para filhas" (só valem na filha).
export function relaunchFlags(
  args: SpawnArgs | null,
  learnedAllow: readonly string[] = [],
): RelaunchFlags {
  if (!args) return NO_FLAGS
  const permissionMode = resolvePermissionMode(args.permissionMode)
  return {
    model: resolveModel(args.model),
    effort: resolveEffort(args.effort),
    advisorModel: resolveAdvisor(args.advisorModel),
    permissionMode,
    disallowedTools: resolveDisallowedTools(permissionMode, args.disallowedTools, {
      handoffChild: args.handoffChild,
    }),
    settings: args.handoffChild ? handoffChildSettings(permissionMode, learnedAllow) : null,
    systemPromptText: args.systemPromptText,
  }
}
