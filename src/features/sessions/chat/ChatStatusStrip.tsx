interface Props {
  // Último subagente do transcript + se terminou em erro (derivado do tool_result
  // do Task). Dado real do transcript; ausente = sem subagente recente.
  subagentName?: string | null
  subagentError?: boolean
}

// Linha do subagente recente, abaixo do transcript. O estado da sessão não entra:
// quem hospeda o chat já o mostra ("Aguardando você"), e repeti-lo em caixa alta
// era uma faixa a mais. Sem subagente, não há linha.
export function ChatStatusStrip({ subagentName, subagentError }: Props) {
  if (!subagentName) return null
  return (
    <div className="flex shrink-0 items-center gap-g1 px-g5 py-g1 font-ui text-label text-[var(--color-text-dim)]">
      <span className="truncate">Subagente {subagentName}</span>
      <span className={subagentError ? 'text-[var(--color-danger)]' : 'text-[var(--color-success)]'}>
        {subagentError ? 'falhou' : 'concluiu'}
      </span>
    </div>
  )
}
