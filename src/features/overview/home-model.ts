import { selectRecentUsage, selectTodayUsage, usageDayKey } from '../../../shared/home-selectors'
import type { UsageDayPoint } from '../../../shared/home-selectors'

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_DAYS = 7

// ---- Hero ----

export interface HeroCopy {
  onTrack: string
  waitingLead: string
  // Só destaca o "você." quando alguém espera de fato: com 0 o amarelo diria o contrário.
  waitingHighlight: boolean
}

export function heroCopy(onTrack: number, waiting: number): HeroCopy {
  return {
    onTrack: onTrack > 0 ? `${onTrack} em pista.` : 'Ninguém em pista.',
    waitingLead:
      waiting === 0 ? 'Nada espera ' : waiting === 1 ? '1 espera ' : `${waiting} esperam `,
    waitingHighlight: waiting > 0,
  }
}

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

// "Qui 17 dez · 15:42", em sentence case — montado à mão: o toLocaleDateString
// pt-BR põe ponto nas abreviações ("qui.", "dez.").
export function heroStamp(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} · ${hh}:${mm}`
}

// ---- KPIs ----

export interface HeroKpis {
  costToday: number
  // Hoje contra a média diária dos 7 dias anteriores (ontem para trás); null sem base.
  costVsAvgPct: number | null
  tokens7d: number
  tokensPerDay: number[]
  sessions7d: number
  sessionsPerDay: number
}

export function heroKpis(perDay: UsageDayPoint[], now: number): HeroKpis {
  const today = selectTodayUsage(perDay, now)
  const previousWeek = selectRecentUsage(perDay, now - DAY_MS).current
  const avg = previousWeek.costUsd / WEEK_DAYS
  const { current } = selectRecentUsage(perDay, now)
  return {
    costToday: today.costUsd,
    costVsAvgPct: avg > 0 ? ((today.costUsd - avg) / avg) * 100 : null,
    tokens7d: current.tokens,
    tokensPerDay: dailySeries(perDay, now, (p) => p.tokens),
    sessions7d: current.sessions,
    sessionsPerDay: Math.round(current.sessions / WEEK_DAYS),
  }
}

// Série dos últimos 7 dias, do mais antigo para hoje; dia sem ponto vale 0.
function dailySeries(
  perDay: UsageDayPoint[],
  now: number,
  pick: (p: UsageDayPoint) => number,
): number[] {
  const byDay = new Map(perDay.map((p) => [p.day, p]))
  const out: number[] = []
  for (let i = WEEK_DAYS - 1; i >= 0; i--) {
    const point = byDay.get(usageDayKey(now - i * DAY_MS))
    out.push(point ? pick(point) : 0)
  }
  return out
}

// Path SVG da sparkline (viewBox 0 0 w h). Série plana fica na linha de base.
export function sparkPath(values: number[], w: number, h: number): string {
  if (values.length === 0) return ''
  const max = Math.max(...values)
  const step = values.length > 1 ? w / (values.length - 1) : 0
  const pad = 1
  return values
    .map((v, i) => {
      const y = max > 0 ? h - pad - (v / max) * (h - 2 * pad) : h - pad
      return `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
}
