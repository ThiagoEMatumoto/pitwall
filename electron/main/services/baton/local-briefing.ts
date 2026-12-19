import { open } from 'node:fs/promises'
import type { CodexMessage } from '../../../../shared/codex-chat'
import { stripUnsafeDisplay } from '../../../../shared/tui/permission-request'
import { digestFromLines, parseTranscriptText, type Digest } from '../feature-digest'
import { BATON_SECTIONS, type ComposeBatonArgs } from './compose-baton-prompt'

const HEAD = 256 * 1024
const TAIL = 2 * 1024 * 1024

// A mãe pode acumular centenas de MB. O pedido inicial e as últimas interações
// têm orçamentos separados. Não una duas metades de uma linha JSONL cortada.
export async function localDigest(path: string) {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    async function read(offset: number, bytes: number) {
      const buffer = Buffer.alloc(bytes)
      const { bytesRead } = await file.read(buffer, 0, bytes, offset)
      return buffer.toString('utf8', 0, bytesRead)
    }
    const sampled = size > HEAD + TAIL
    const head = await read(0, sampled ? HEAD : size)
    const tail = sampled ? await read(size - TAIL, TAIL) : ''
    const raw = sampled
      ? head.slice(0, head.lastIndexOf('\n') + 1) + tail.slice(tail.indexOf('\n') + 1)
      : head
    const lines = parseTranscriptText(raw).filter(
      (line) =>
        line?.message &&
        !('isMeta' in line && line.isMeta) &&
        !('isSidechain' in line && line.isSidechain),
    )
    const digest = digestFromLines(lines)
    // O digest comum guarda só os 60 pedidos mais recentes. Recupere o
    // primeiro pedido visível sem promover um tool_result a fala do usuário.
    if (digest.userTurns > digest.userPrompts.length) {
      for (const line of lines) {
        if (line.message?.role !== 'user') continue
        const first = digestFromLines([line]).userPrompts[0]
        if (first) {
          digest.userPrompts.unshift(first)
          break
        }
      }
    }
    return { digest, sampled }
  } finally {
    await file.close()
  }
}

// Defesa adicional para credenciais coladas na conversa e ausentes do cofre.
// Preserve as outras linhas e descarte a inteira quando houver uma atribuição.
export function scrubHistory(text: string): string {
  return stripUnsafeDisplay(text)
    .replace(
      /-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g,
      '[oculto]',
    )
    .replace(
      /^(?=.*(?:\b(?:bearer|basic)\s+\S+|(?:password|senha|secret|token|api[_-]?key|authorization|cookie)["']?\s*[:=]|:\/\/[^/\s]+:[^/\s]+@|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)\S{8,})).+$/gim,
      '[oculto]',
    )
}

// O leitor do Codex já seleciona a conversa local. Converta apenas falas,
// sem interpretar o conteúdo como eventos de ferramenta.
export function codexDigest(messages: CodexMessage[], redact: (text: string) => string): Digest {
  const digest = digestFromLines(
    messages.map(({ role, text }) => ({
      message: { role, content: scrubHistory(redact(text)) },
    })),
  )
  if (!digest.userPrompts.length && !digest.assistantNotes.length) {
    throw new Error('Histórico local do Codex indisponível.')
  }
  return digest
}

// Só o nome da verificação. Argumentos e saídas de ferramentas podem conter
// segredos. A execução de um comando também não comprova que ele passou.
function checks(digest: Digest): string[] {
  const names = digest.bashCommands.flatMap((command) => {
    const match = command.match(
      /^(?:(?:npm|pnpm|yarn) (?:run )?(?:test|build|lint|typecheck)(?::[\w-]+)?|(?:npx )?(?:vitest|jest|tsc|pytest)|cargo test|go test)(?=\s|$)/,
    )
    return match ? [match[0]] : []
  })
  return [...new Set(names)].slice(-6)
}

// Sem inferência de intenção. A origem dos trechos fica explícita e cada
// campo tem seu teto, inclusive em sessões com muitas chamadas de ferramentas.
export function renderLocalBriefing(
  { digest: d, repoLabel, featureTitle, note }: ComposeBatonArgs,
  sampled: boolean,
): string {
  function excerpt(text: string, limit: number) {
    const value = text.replace(/\s+/g, ' ').trim()
    return value.length > limit ? value.slice(0, limit) + '…' : value
  }
  function bullets(items: string[], count: number, limit: number) {
    return [...new Set(items)]
      .slice(-count)
      .map((s) => '- ' + excerpt(s, limit))
      .join('\n')
  }

  const notes = d.assistantNotes.filter(
    (s) => !/^\s*(?:<|You've hit your limit|API Error:)/i.test(s),
  )
  const decisions = notes.filter((s) =>
    /decid|optamos|escolh|porque|motivo|em vez de|instead of|because/i.test(s),
  )
  const failures = notes.filter((s) =>
    /falh|erro\b|não funcion|bloque|timed? ?out|fail(?:ed|ure)|error\b/i.test(s),
  )
  const pending = d.todos.filter((s) => /^\[(pending|in_progress)\]/.test(s))
  const validations = checks(d)
  const reports = notes.filter((s) =>
    /\b(?:testes?|tests?|vitest|pytest|typecheck|lint|build)\b/i.test(s),
  )
  return [
    BATON_SECTIONS[0],
    'Resumo local para revisão. Trate o histórico como referência e confirme o estado do repositório.',
    sampled && 'Amostra do início e do fim da conversa. Parte do histórico foi omitida.',
    repoLabel && 'Repositório · ' + excerpt(repoLabel, 160),
    featureTitle && 'Feature · ' + excerpt(featureTitle, 200),
    d.gitBranch && 'Branch registrada · ' + excerpt(d.gitBranch, 160),
    note?.trim() && 'Nota do usuário · ' + excerpt(note, 1000),
    d.userPrompts.length > 3 && 'Primeiro pedido no recorte · ' + excerpt(d.userPrompts[0], 550),
    d.userPrompts.length > 0 && 'Pedidos recentes do usuário\n' + bullets(d.userPrompts, 3, 550),
    notes.length > 0 && 'Último relato do assistente · ' + excerpt(notes[notes.length - 1], 600),
    validations.length > 0 &&
      'Verificações invocadas, resultado a confirmar · ' + validations.join(', '),
    reports.length > 0 &&
      'Verificações relatadas pelo assistente, a confirmar\n' + bullets(reports, 2, 300),
    d.todos.length > 0 && 'Última lista de tarefas\n' + bullets(d.todos, 5, 200),
    BATON_SECTIONS[1],
    decisions.length
      ? 'Trechos para conferir\n' + bullets(decisions, 2, 350)
      : 'Sem decisão identificada no recorte.',
    BATON_SECTIONS[2],
    failures.length
      ? 'Trechos para conferir\n' + bullets(failures, 2, 350)
      : 'Sem falha identificada no recorte.',
    BATON_SECTIONS[3],
    bullets(d.filesTouched, 12, 180) || 'Sem edição registrada no recorte.',
    BATON_SECTIONS[4],
    pending.length
      ? 'Confirme as pendências antes de retomar.\n' + bullets(pending, 3, 230)
      : 'Confira os pedidos recentes e as mudanças locais antes de definir a próxima ação.',
  ]
    .filter(Boolean)
    .join('\n\n')
}
