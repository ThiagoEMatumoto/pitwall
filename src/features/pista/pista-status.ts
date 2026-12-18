import type { ComponentType } from 'react'
import { Circle, Loader, Zap, type LucideProps } from 'lucide-react'
import type { LiveSessionInfo } from '../../../shared/types/ipc'

type LiveStatus = LiveSessionInfo['status']

// Rótulo de estado do card: SEMPRE texto, nunca só cor. Não há estado de erro
// em LiveSessionInfo.status; quando houver, entra aqui como 'ERRO' (flag-error).
export interface PistaTone {
  label: 'SUA VEZ' | 'ANDANDO' | 'OCIOSO'
  // Classe de texto do rótulo e a cor (var) da barra lateral do card.
  textClass: string
  barColor: string
}

export function pistaTone(status: LiveStatus): PistaTone {
  switch (status) {
    case 'waiting':
      return {
        label: 'SUA VEZ',
        textClass: 'text-flag-attention',
        barColor: 'var(--color-flag-attention)',
      }
    case 'working':
    case 'starting':
      return {
        label: 'ANDANDO',
        textClass: 'text-flag-running',
        barColor: 'var(--color-flag-running)',
      }
    case 'idle':
    case 'ended':
    default:
      return { label: 'OCIOSO', textClass: 'text-text-dim', barColor: 'var(--color-text-dim)' }
  }
}

// A FORMA carrega o status (gira trabalhando, raio aguardando, círculo ocioso).
// Aguardando é desenhado pelo ApexDot pulsante no card; o raio fica de reserva
// para quem só tem o ícone.
export function statusIcon(status: LiveStatus): {
  icon: ComponentType<LucideProps>
  spin: boolean
} {
  switch (status) {
    case 'working':
    case 'starting':
      return { icon: Loader, spin: true }
    case 'waiting':
      return { icon: Zap, spin: false }
    case 'idle':
    case 'ended':
    default:
      return { icon: Circle, spin: false }
  }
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
