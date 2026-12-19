import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, History } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { stripUnsafeDisplay } from '../../../../shared/tui/permission-request'
import type { TuiHistorySearch } from '../tui-picker-parser'
import { historyAcceptEffect } from '../history-search-keys'

interface Props {
  picker: TuiHistorySearch
  // Ausentes = card só leitura (sem PTY ou resposta em voo). onQuery resolve false
  // quando as teclas não foram escritas no terminal.
  onQuery?: (prev: string, next: string) => Promise<boolean>
  onOlder?: () => void
  onNewer?: () => void
  onSelect?: (index: number) => void
  onAccept?: () => void
  onFill?: () => void
  onCancel?: () => void
  onScope?: () => void
  sent?: boolean
}

const btn =
  'rounded-control border border-[var(--color-border)] px-g2 py-g1 text-caption font-medium transition hover:border-[var(--color-accent)]/60 disabled:opacity-40 focus-ring'

// Busca de histórico (Ctrl+R). Duas telas da CLI, com teclas diferentes (ver
// tui-picker-parser): inline, Enter ENVIA o prompt achado; no modal do fullscreen, Enter
// só PREENCHE a caixa do terminal. O card diz qual das duas vale antes do clique.
export function HistorySearchCard({
  picker,
  onQuery,
  onOlder,
  onNewer,
  onSelect,
  onAccept,
  onFill,
  onCancel,
  onScope,
  sent,
}: Props) {
  const live = !sent
  const [query, setQuery] = useState(picker.query)
  const focused = useRef(false)
  // O que o terminal já recebeu e o que o campo quer. Uma edição no meio da query vira
  // várias teclas tocando por ~30 ms cada, e o PTY recusa outra resposta nesse meio-tempo:
  // as edições de depois esperam e saem como a diferença do que o terminal TEM, nunca do
  // que o campo mostrava. Tecla recusada (outra resposta tocando) devolve o campo ao
  // terminal, senão campo e terminal divergem para sempre.
  const inTerminal = useRef(picker.query)
  const wanted = useRef(picker.query)
  const playing = useRef(false)
  // A fila atravessa renders: cada passo usa o onQuery atual, não o do primeiro.
  const onQueryRef = useRef(onQuery)
  onQueryRef.current = onQuery
  useEffect(() => {
    if (focused.current) return
    setQuery(picker.query)
    if (!playing.current) inTerminal.current = wanted.current = picker.query
  }, [picker.query])

  async function flushQuery() {
    if (playing.current) return
    playing.current = true
    try {
      while (wanted.current !== inTerminal.current) {
        const target = wanted.current
        const play = onQueryRef.current
        if (!play || !(await play(inTerminal.current, target))) {
          wanted.current = inTerminal.current
          setQuery(inTerminal.current)
          return
        }
        inTerminal.current = target
      }
    } finally {
      playing.current = false
    }
  }
  const effect = historyAcceptEffect(picker)
  const modal = picker.mode === 'modal'
  const result = modal
    ? picker.results?.find((r) => r.index === picker.cursorIndex)?.text
    : picker.match
  const hasResult = result != null && !picker.noMatch

  return (
    <div
      data-testid="history-search"
      data-mode={picker.mode}
      className="rounded-control border border-[var(--color-border)] bg-[var(--color-surface)]/40 text-ui"
    >
      <div className="flex items-center gap-g1 border-b border-[var(--color-border)] px-g3 py-g2">
        <Icon as={History} size={14} className="shrink-0 text-[var(--color-text-dim)]" />
        <span className="font-medium text-[var(--color-text)]">Busca no histórico de prompts</span>
        {modal && (
          <button
            type="button"
            data-testid="history-scope"
            disabled={!live || onScope == null}
            onClick={onScope}
            title="Alterna entre todos os projetos, esta sessão e este projeto (ctrl+s)"
            className="ml-auto rounded-control border border-[var(--color-border)] px-g1 py-g0h text-caption text-[var(--color-text-dim)] transition hover:text-[var(--color-text)] disabled:opacity-40 focus-ring"
          >
            Escopo: {scopeLabel(picker.scope)}
          </button>
        )}
      </div>
      <div className="flex flex-col gap-g2 px-g3 py-g2">
        <input
          data-testid="history-query"
          value={query}
          disabled={!live || onQuery == null}
          placeholder="Digite para buscar…"
          onFocus={() => (focused.current = true)}
          onBlur={() => (focused.current = false)}
          onChange={(e) => {
            wanted.current = e.target.value
            setQuery(e.target.value)
            void flushQuery()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hasResult) {
              e.preventDefault()
              onAccept?.()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              onCancel?.()
            }
          }}
          className="w-full rounded-control border border-[var(--color-border)] bg-[var(--color-bg)] px-g2 py-g1 font-mono text-caption text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]/60 focus-ring"
        />
        {modal ? (
          <ModalResults
            picker={picker}
            live={live}
            onSelect={onSelect}
            onOlder={onOlder}
            onNewer={onNewer}
          />
        ) : (
          <div data-testid="history-match" className="text-caption text-[var(--color-text)]">
            {picker.noMatch ? (
              <>
                Nenhum prompt encontrado para{' '}
                <span className="font-mono">{stripUnsafeDisplay(picker.query)}</span>
              </>
            ) : hasResult ? (
              <>
                Encontrado: <span className="font-mono">{stripUnsafeDisplay(result!)}</span>
              </>
            ) : (
              'Digite para buscar nos prompts enviados neste projeto.'
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-g1">
          <button
            type="button"
            data-testid="history-accept"
            disabled={!live || onAccept == null || !hasResult}
            onClick={onAccept}
            className={`${btn} ${effect === 'send' ? 'border-[var(--color-accent)]/50' : ''}`}
          >
            {effect === 'send' ? 'Enviar este prompt (Enter)' : 'Usar este prompt (Enter)'}
          </button>
          {!modal && (
            <>
              <button
                type="button"
                data-testid="history-fill"
                disabled={!live || onFill == null || !hasResult}
                onClick={onFill}
                className={btn}
              >
                Só preencher (Tab)
              </button>
              <button
                type="button"
                data-testid="history-older"
                disabled={!live || onOlder == null || !hasResult}
                onClick={onOlder}
                className={btn}
              >
                Anterior (Ctrl+R)
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="history-cancel"
            disabled={!live || onCancel == null}
            onClick={onCancel}
            className={`${btn} hover:border-[var(--color-danger)]/40`}
          >
            {!modal && picker.query !== '' ? 'Cancelar (Ctrl+C)' : 'Cancelar (Esc)'}
          </button>
        </div>
        <div data-testid="history-effect" className="text-caption text-[var(--color-text-dim)]">
          {sent
            ? 'Enviado ao terminal…'
            : effect === 'send'
              ? 'Enviar manda o prompt ao Claude na hora. Só preencher deixa o texto na caixa do terminal, sem enviar. Cancelar fecha a busca e devolve o que havia na caixa.'
              : 'Usar só preenche a caixa do terminal: nada é enviado ao Claude. Cancelar devolve o que havia na caixa.'}
        </div>
      </div>
    </div>
  )
}

function scopeLabel(scope: string | undefined): string {
  if (scope === 'everywhere') return 'todos os projetos'
  if (scope === 'session') return 'esta sessão'
  if (scope === 'project') return 'este projeto'
  return scope ?? '?'
}

function ModalResults({
  picker,
  live,
  onSelect,
  onOlder,
  onNewer,
}: {
  picker: TuiHistorySearch
  live: boolean
  onSelect?: (index: number) => void
  onOlder?: () => void
  onNewer?: () => void
}) {
  const results = picker.results ?? []
  if (results.length === 0) {
    return <div className="text-caption text-[var(--color-text)]">Nenhum prompt encontrado.</div>
  }
  return (
    <div className="flex flex-col gap-g1">
      <button
        type="button"
        aria-label="Mais antigo"
        data-testid="history-up"
        disabled={!live || onOlder == null}
        onClick={onOlder}
        className="self-start rounded-control p-g0h text-[var(--color-text-dim)] transition hover:text-[var(--color-text)] disabled:opacity-30 focus-ring"
      >
        <Icon as={ChevronUp} size={13} />
      </button>
      {results.map((r) => {
        const current = r.index === picker.cursorIndex
        return (
          <button
            key={r.index}
            type="button"
            data-testid={`history-result-${r.index}`}
            disabled={!live || onSelect == null}
            onClick={() => onSelect?.(r.index)}
            className={`focus-ring flex items-baseline gap-g2 rounded-control border px-g2 py-g0h text-left text-caption transition hover:border-[var(--color-accent)]/60 disabled:opacity-40 ${
              current
                ? 'border-[var(--color-accent)]/60 bg-[var(--color-accent)]/10'
                : 'border-[var(--color-border)]'
            }`}
          >
            <span className="shrink-0 text-caption text-[var(--color-text-dim)]">
              {stripUnsafeDisplay(r.age)}
            </span>
            <span className="min-w-0 truncate font-mono text-[var(--color-text)]">
              {stripUnsafeDisplay(r.text)}
            </span>
          </button>
        )
      })}
      <button
        type="button"
        aria-label="Mais recente"
        data-testid="history-down"
        disabled={!live || onNewer == null}
        onClick={onNewer}
        className="self-start rounded-control p-g0h text-[var(--color-text-dim)] transition hover:text-[var(--color-text)] disabled:opacity-30 focus-ring"
      >
        <Icon as={ChevronDown} size={13} />
      </button>
    </div>
  )
}
