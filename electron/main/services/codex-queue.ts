// Mensagem para um Codex no Terminal. O TUI dele não tem espelho de tela, e um Enter
// digitado às cegas aprovaria um overlay de comando; `codex queue` entrega pela fila
// da própria CLI, que espera o fim do turno e retém a mensagem com aprovação aberta.
// rc 0 significa ACEITA pela fila, nunca entregue: quem prova é o rollout
// (deliveryProof em prompt-queue-store.ts).
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { getDb } from './db'
import { codexTerminalThread } from './codex-thread'
import { sessionSpawnEnv } from './custom-env'
import { codexProvider } from './providers/codex'

const execFileAsync = promisify(execFile)
const SUBMIT_TIMEOUT_MS = 15_000

// 'uncertain' = o processo foi morto pelo prazo: pode ter aceitado antes.
export type CliSubmit = 'accepted' | 'rejected' | 'uncertain'

export interface CliQueue {
  threadId: string
  submit(text: string): Promise<CliSubmit>
}

export interface CliQueueRefusal {
  refused: string
}

// O Codex está abrindo ou trocando de conversa: a mensagem espera na fila do Pitwall.
export interface CliQueueHold {
  held: 'thread-ambiguous'
}

const UNDECIDABLE =
  'Esta sessão do Codex abriu mais de uma conversa (/new, /fork ou edição de uma mensagem anterior), e o Pitwall não sabe qual está na tela. Nada foi enviado. Peça ao usuário para levar o texto ao terminal dela.'

function codexCommand(): string[] {
  const command = codexProvider.resolveCommand((key) => {
    const row = getDb().prepare('SELECT value FROM app_prefs WHERE key = ?').get(key) as
      { value: string } | undefined
    return row?.value?.trim()
  })
  // A pref pode levar argumentos, porque o spawn da sessão a interpola no shell.
  return command.split(/\s+/)
}

// O env do Electron GUI não herda o PATH do rc (mesmo motivo do claude-cli.ts). Só a
// resolução passa pelo login shell; a mensagem vai por execFile direto no binário.
const resolved = new Map<string, string>()
async function absoluteBin(bin: string): Promise<string> {
  if (isAbsolute(bin) || process.platform === 'win32') return bin
  const cached = resolved.get(bin)
  if (cached) return cached
  try {
    const { stdout } = await execFileAsync(
      process.env.SHELL || 'zsh',
      ['-lic', 'command -v -- "$0"', bin],
      { timeout: 10_000 },
    )
    const found = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .reverse()
      .find((line) => isAbsolute(line))
    if (!found) return bin
    resolved.set(bin, found)
    return found
  } catch {
    return bin
  }
}

async function target(sessionId: string, ptyPid: number | null) {
  const thread = await codexTerminalThread(sessionId, ptyPid)
  if (thread === 'ambiguous') return { held: 'thread-ambiguous' as const }
  return thread === 'undecidable' ? { refused: UNDECIDABLE } : thread
}

// null = não é Codex no Terminal, ou a conversa ainda não tem id (nenhum turno).
export async function codexCliQueue(
  sessionId: string,
  ptyPid: number | null,
  timeout = SUBMIT_TIMEOUT_MS,
): Promise<CliQueue | CliQueueRefusal | CliQueueHold | null> {
  const first = await target(sessionId, ptyPid)
  if (!first || !('threadId' in first)) return first
  const [command, ...args] = codexCommand()
  const bin = await absoluteBin(command.replace(/^~(?=\/)/, homedir()))
  // Achar o binário pode levar segundos: a conversa é escolhida depois, junto do envio.
  const thread = await target(sessionId, ptyPid)
  if (!thread || !('threadId' in thread)) return thread
  const { threadId, cwd } = thread
  return {
    threadId,
    async submit(text) {
      // Um valor começando com '-' seria lido como opção. O espaço não muda a prova,
      // que compara sem as bordas.
      const message = text.startsWith('-') ? ` ${text}` : text
      try {
        await execFileAsync(
          bin,
          [...args, 'queue', '--thread', threadId, '--message', message],
          { cwd, env: sessionSpawnEnv(), timeout },
        )
        return 'accepted'
      } catch (err) {
        return (err as { killed?: boolean }).killed ? 'uncertain' : 'rejected'
      }
    },
  }
}
