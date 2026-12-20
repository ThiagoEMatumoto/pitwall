import { createReadStream } from 'node:fs'
import type { CodexMessage } from '../../../../shared/codex-chat'
import { stripUnsafeDisplay } from '../../../../shared/tui/permission-request'
import {
  contentText,
  createDigestBuilder,
  parseTranscriptText,
  type Digest,
} from '../feature-digest'
import { BATON_SECTIONS, type ComposeBatonArgs } from './compose-baton-prompt'

// Um resultado com imagem pode ocupar dezenas de MB em uma única linha.
// Descarte só a linha gigante, sem cortar o meio da conversa ou juntar fragmentos.
const MAX_LINE = 2 * 1024 * 1024
const automatic =
  /^(?:<|Another Claude session sent a message:|Tool loaded\.(?:\s|$)|\[Plan written by Claude and approved by user\]|This session is being continued from a previous conversation|(?:\[Pitwall\]|\[Request interrupted by user))/i
const decision = /decid|decis[aã]o|optamos|escolh|porque|motivo|em vez de|instead of|because/i
const failure = /falh|erro\b|não funcion|bloque|timed? ?out|fail(?:ed|ure)|error\b/i

function briefingBuilder() {
  const builder = createDigestBuilder()
  let first = ''
  const decisions: string[] = []
  const failures: string[] = []
  function add(line: Parameters<typeof builder.add>[0]) {
    if (
      !line?.message ||
      ('isMeta' in line && line.isMeta) ||
      ('isSidechain' in line && line.isSidechain)
    )
      return
    let text = contentText(line.message.content).trim()
    if (line.message.role === 'user') {
      if ('isCompactSummary' in line && line.isCompactSummary) return
      // Claude também registra mensagens recebidas durante o turno com um
      // prefixo e instruções automáticas depois da fala do usuário.
      text = text
        .replace(/^The user sent a new message while you were working:\s*/i, '')
        .split(/\n(?:This is how Claude Code surfaces messages|<system-reminder\b)/i, 1)[0]
        .trim()
      if (!text || automatic.test(text)) return
      if (!first) first = text.slice(0, 800)
      builder.add({ ...line, message: { role: 'user', content: text } })
      return
    } else if (line.message.role === 'assistant' && text && !text.startsWith('<')) {
      for (const [pattern, list] of [
        [decision, decisions],
        [failure, failures],
      ] as const) {
        if (!pattern.test(text)) continue
        list.push(text.slice(0, 600))
        if (list.length > 2) list.shift()
      }
    }
    builder.add(line)
  }
  function finish() {
    const digest = builder.finish()
    if (first && digest.userTurns > digest.userPrompts.length) digest.userPrompts.unshift(first)
    // Preserve evidências anteriores à janela das últimas 60 notas.
    const older = [...new Set([...decisions, ...failures])].filter(
      (s) => !digest.assistantNotes.includes(s),
    )
    digest.assistantNotes.unshift(...older)
    return digest
  }
  return { add, finish }
}

export async function localDigest(path: string) {
  const builder = briefingBuilder()
  let partial = ''
  let skipping = false
  let sampled = false
  function consume(raw: string) {
    for (const line of parseTranscriptText(raw)) builder.add(line)
  }
  for await (const chunk of createReadStream(path, { encoding: 'utf8' })) {
    const parts = (chunk as string).split('\n')
    for (const [index, part] of parts.entries()) {
      if (partial.length + part.length > MAX_LINE) {
        skipping = true
        sampled = true
      }
      if (!skipping) partial += part
      if (index === parts.length - 1) break
      if (!skipping) consume(partial)
      partial = ''
      skipping = false
    }
  }
  if (!skipping && partial) consume(partial)
  return { digest: builder.finish(), sampled }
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
  const builder = briefingBuilder()
  for (const { role, text } of messages) {
    builder.add({ message: { role, content: scrubHistory(redact(text)) } })
  }
  const digest = builder.finish()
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
  const decisions = notes.filter((s) => decision.test(s))
  const failures = notes.filter((s) => failure.test(s))
  const pending = d.todos.filter((s) => /^\[(pending|in_progress)\]/.test(s))
  const validations = checks(d)
  const reports = notes.filter((s) =>
    /\b(?:testes?|tests?|vitest|pytest|typecheck|lint|build)\b/i.test(s),
  )
  return [
    BATON_SECTIONS[0],
    'Resumo local para revisão. Trate o histórico como referência e confirme o estado do repositório.',
    sampled && 'Registros individuais muito grandes foram omitidos.',
    repoLabel && 'Repositório · ' + excerpt(repoLabel, 160),
    featureTitle && 'Feature · ' + excerpt(featureTitle, 200),
    d.gitBranch && 'Branch registrada · ' + excerpt(d.gitBranch, 160),
    note?.trim() && 'Nota do usuário · ' + excerpt(note, 1000),
    d.userPrompts.length > 8 && 'Primeiro pedido registrado · ' + excerpt(d.userPrompts[0], 550),
    d.userPrompts.length > 0 && 'Pedidos recentes do usuário\n' + bullets(d.userPrompts, 8, 550),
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
