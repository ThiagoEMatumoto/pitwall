import type { LiveSessionInfo } from '../../../shared/types/ipc'

type LiveStatus = LiveSessionInfo['status']

// Rótulo de estado do card: SEMPRE texto, nunca só cor. Cor só em "Sua vez" (e em
// "Erro", quando LiveSessionInfo.status ganhar um estado de erro: entra aqui com
// flag-error); o resto fica em text-dim, peso regular. No Claro o "Sua vez" fica
// na cor de texto e o âmbar vai só na barra (a bandeira de texto lá é ouro escuro).
export interface PistaTone {
  label: 'Sua vez' | 'Andando' | 'Ocioso'
  // Classe do rótulo e a cor (var) da barra de 3px do card.
  textClass: string
  barColor: string
}

export function pistaTone(status: LiveStatus): PistaTone {
  switch (status) {
    case 'waiting':
      return {
        label: 'Sua vez',
        textClass: 'font-medium text-flag-attention in-data-[scheme=light]:text-text',
        barColor: 'var(--color-flag-attention-fill)',
      }
    case 'working':
    case 'starting':
      return { label: 'Andando', textClass: 'text-text-dim', barColor: 'var(--color-text-dim)' }
    case 'idle':
    case 'ended':
    default:
      return { label: 'Ocioso', textClass: 'text-text-dim', barColor: 'var(--color-border)' }
  }
}

// 2ª linha do card: a primeira candidata (última fala, projeto, repo) que diz algo
// além do nome. Sessão costuma ter o nome do repo, e "demo-api / demo-api" era
// ruído. Sem nenhuma, o card fica com uma linha.
export function cardSubtitle(
  name: string,
  candidates: ReadonlyArray<string | null | undefined>,
): string | null {
  const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
  for (const candidate of candidates) {
    const line = candidate?.replace(/\s+/g, ' ').trim()
    if (line && key(line) !== key(name)) return line
  }
  return null
}

// Descrição longa: tooltip do card e itens do menu "em 2º plano".
export function statusLabel(status: LiveStatus): string {
  switch (status) {
    case 'working':
      return 'trabalhando'
    case 'starting':
      return 'iniciando'
    case 'waiting':
      return 'aguardando você'
    case 'idle':
      return 'ocioso'
    case 'ended':
    default:
      return 'encerrada'
  }
}

// Tooltip do card: status · tempo relativo, e a prévia do último texto embaixo.
export function cardTooltip(
  status: LiveStatus,
  when: string,
  lastText: string | null | undefined,
): string {
  const preview = lastText?.replace(/\s+/g, ' ').trim()
  return `${statusLabel(status)} · ${when}${preview ? `\n${preview}` : ''}`
}
