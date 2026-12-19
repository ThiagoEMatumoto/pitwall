import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { scrubHistory } from './local-briefing'

const exec = promisify(execFile)
const sensitiveName =
  /(?:^|\/)(?:\.env(?:\.|$)|\.ssh(?:\/|$)|\.npmrc$|\.netrc$|id_(?:rsa|ed25519)|[^/]*(?:secret|credential|token|password|\.pem$|\.key$|\.p12$))/i

export interface ExecutionContext {
  cwd?: string | null
  purpose?: string | null
  objective?: string | null
  linkedObjectives: string[]
  handoff?: {
    id: string
    task: string
    mode: string
    current_step?: string | null
    pending_question?: string | null
  } | null
}

// Consulta única, no diretório da sessão. Sem diff, mensagens de commit,
// remotes, argumentos de ferramentas nem conteúdo dos arquivos.
async function gitState(cwd: string, clean: (text: string) => string): Promise<string[]> {
  try {
    const { stdout } = await exec(
      'git',
      [
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        'status',
        '--porcelain=v2',
        '--branch',
        '--no-renames',
        '--ignore-submodules=all',
        '-z',
      ],
      { cwd, timeout: 2000, maxBuffer: 256 * 1024, windowsHide: true },
    )
    const state: string[] = []
    let count = 0
    const files: string[] = []
    for (const record of stdout.split('\0')) {
      if (record.startsWith('# branch.head ')) state.push('Branch · ' + clean(record.slice(14)))
      if (record.startsWith('# branch.oid ')) state.push('HEAD · ' + record.slice(13, 25))
      if (!record || record.startsWith('#')) continue
      count++
      // Porcelain v2: oito campos antes do caminho, dez para conflitos.
      const path = record
        .split(' ')
        .slice(record[0] === '?' ? 1 : record[0] === 'u' ? 10 : 8)
        .join(' ')
      if (!path || sensitiveName.test(path) || files.length >= 12) continue
      const status = record[0] === '?' ? '??' : record.slice(2, 4)
      files.push('- ' + status + ' ' + clean(path))
    }
    state.push(count ? 'Mudanças locais · ' + count : 'Git · sem alterações locais', ...files)
    if (count > files.length) state.push('Alguns caminhos foram omitidos.')
    return state
  } catch {
    return ['Estado do Git indisponível.']
  }
}

export async function executionContext(
  { cwd, purpose, objective, linkedObjectives, handoff }: ExecutionContext,
  redact: (text: string) => string,
): Promise<string> {
  const clean = (text: string) =>
    scrubHistory(redact(text)).replace(/\s+/g, ' ').trim().slice(0, 420)
  const lines = [
    purpose && 'Propósito · ' + clean(purpose),
    objective && 'Objetivo da feature · ' + clean(objective),
    ...linkedObjectives.slice(0, 4).map((title) => 'Objetivo vinculado · ' + clean(title)),
    handoff && 'Delegação · ' + clean(handoff.id + ' · ' + handoff.mode + ' · ' + handoff.task),
    handoff?.current_step && 'Em andamento · ' + clean(handoff.current_step),
    handoff?.pending_question && 'Pergunta pendente · ' + clean(handoff.pending_question),
  ].filter(Boolean)
  if (cwd && isAbsolute(cwd)) {
    lines.push('Diretório de trabalho · ' + clean(cwd), ...(await gitState(cwd, clean)))
  }
  return lines.length ? ['## Contexto do Pitwall', ...lines].join('\n') : ''
}
