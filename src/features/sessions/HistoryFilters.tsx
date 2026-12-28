import { PROVIDER_BADGES } from '../../../shared/agent-providers'
import type { AgentProviderId, SessionHistoryIdentity } from '../../../shared/types/ipc'

export interface HistoryFilter {
  provider: 'all' | AgentProviderId
  role: 'all' | 'mother' | 'child' | 'independent'
}

export const emptyHistoryFilter: HistoryFilter = { provider: 'all', role: 'all' }

export function matchesHistoryFilter(item: SessionHistoryIdentity, filter: HistoryFilter): boolean {
  if (filter.provider !== 'all' && filter.provider !== (item.provider ?? 'claude')) return false
  switch (filter.role) {
    case 'mother':
      return !!item.isMother
    case 'child':
      return !!item.isChild
    case 'independent':
      return !item.isMother && !item.isChild
    default:
      return true
  }
}

export function historyIdentityText(item: SessionHistoryIdentity, hideProvider = false): string {
  const labels: string[] = []
  if (!hideProvider) labels.push(PROVIDER_BADGES[item.provider ?? 'claude'])
  if (item.isMother) labels.push('Mãe')
  if (item.isChild) labels.push(item.motherTitle ? `Filha de ${item.motherTitle}` : 'Filha')
  if (!item.isChild && !item.isMother) labels.push('Independente')
  return labels.join(' · ')
}

export function HistoryIdentity({
  item,
  hideProvider,
}: {
  item: SessionHistoryIdentity
  hideProvider?: boolean
}) {
  const label = historyIdentityText(item, hideProvider)
  return (
    <span className="block truncate text-caption text-text-dim" title={label}>
      {label}
    </span>
  )
}

const selectStyle =
  'min-w-0 rounded-control border border-border bg-surface px-g2 py-g1 text-caption text-text focus-visible:border-accent'

export function HistoryFilters({
  value,
  onChange,
  hideProvider,
}: {
  value: HistoryFilter
  onChange: (value: HistoryFilter) => void
  hideProvider?: boolean
}) {
  return (
    <div className="flex items-center gap-g2">
      {!hideProvider && (
        <select
          aria-label="Provedor"
          className={selectStyle}
          value={value.provider}
          onChange={(e) =>
            onChange({ ...value, provider: e.target.value as HistoryFilter['provider'] })
          }
        >
          <option value="all">Todos os provedores</option>
          <option value="codex">Codex</option>
          <option value="claude">Claude</option>
        </select>
      )}
      <select
        aria-label="Papel"
        className={selectStyle}
        value={value.role}
        onChange={(e) => onChange({ ...value, role: e.target.value as HistoryFilter['role'] })}
      >
        <option value="all">Todos os papéis</option>
        <option value="mother">Mães</option>
        <option value="child">Filhas</option>
        <option value="independent">Independentes</option>
      </select>
    </div>
  )
}
