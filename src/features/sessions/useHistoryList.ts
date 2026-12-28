import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionHistoryIdentity } from '../../../shared/types/ipc'
import { emptyHistoryFilter, matchesHistoryFilter } from './HistoryFilters'

const PAGE_SIZE = 50

// Search the full snapshot. Only create rows for the pages the user opened.
export function useHistoryList<T extends SessionHistoryIdentity>(
  load: () => Promise<T[]>,
  matches: (item: T, query: string) => boolean,
) {
  const [result, setResult] = useState<T[] | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(emptyHistoryFilter)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    setResult(null)
    // StrictMode immediately cleans up the first effect. Avoid starting a second disk scan.
    queueMicrotask(async () => {
      if (cancelled) return
      try {
        const rows = await load()
        if (!cancelled) setResult(rows)
      } catch {
        if (!cancelled) setResult('failed')
      }
    })
    return () => {
      cancelled = true
    }
  }, [load, attempt])

  const filtered = useMemo(() => {
    if (!Array.isArray(result)) return []
    const q = query.trim()
    return result.filter((row) => matchesHistoryFilter(row, filter) && matches(row, q))
  }, [result, query, filter, matches])

  useEffect(() => {
    setLimit(PAGE_SIZE)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [filtered])

  return {
    query,
    setQuery,
    filter,
    setFilter,
    listRef,
    loading: result === null,
    failed: result === 'failed',
    retry: () => setAttempt((i) => i + 1),
    count: Array.isArray(result) ? result.length : 0,
    rows: filtered.slice(0, limit),
    total: filtered.length,
    showMore: () => setLimit((n) => n + PAGE_SIZE),
  }
}
