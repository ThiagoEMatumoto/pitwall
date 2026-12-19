import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { UsageStatus } from '../../../shared/types/ipc'

const HOUR = 3_600_000
const TAIL_BYTES = 256 * 1024
const MAX_CANDIDATES = 96
const MAX_TAILS = 8

// A data da pasta é a de criação da sessão. Inclua sessões
// anteriores ainda em uso e ordene pelo mtime antes de abrir qualquer arquivo.
async function recentSessions(now: number) {
  const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')
  const paths: string[] = []
  for (let offset = 0; offset < 15 && paths.length < MAX_CANDIDATES; offset++) {
    const date = new Date(now)
    date.setDate(date.getDate() - offset)
    const dir = join(
      root,
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    )
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const names = entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name)
    // Os nomes rollout-AAAA-MM-DDTHH-mm-ss-... já incluem a hora de início.
    for (const name of names.sort().reverse().slice(0, MAX_CANDIDATES - paths.length)) {
      paths.push(join(dir, name))
    }
  }
  const files = await Promise.all(
    paths.map(async (path) => ({ path, mtime: (await stat(path).catch(() => null))?.mtimeMs ?? 0 })),
  )
  return files.filter((f) => f.mtime > 0).sort((a, b) => b.mtime - a.mtime).slice(0, MAX_TAILS)
}

function parseLimits(line: string, now: number): UsageStatus | undefined {
  if (!line.includes('"rate_limits"') || !line.includes('"token_count"')) return
  try {
    const event = JSON.parse(line)
    if (event?.type !== 'event_msg' || event.payload?.type !== 'token_count') return
    const limits = event.payload.rate_limits
    if (!limits || (limits.limit_id != null && limits.limit_id !== 'codex')) return
    if (typeof event.timestamp !== 'string') return
    const fetchedAt = Date.parse(event.timestamp)
    if (!Number.isFinite(fetchedAt) || fetchedAt > now + 60_000) return

    const status: UsageStatus = { state: 'ok', fetchedAt }
    // A janela semanal pode ser a única e ocupar a posição primary.
    for (const window of [limits.primary, limits.secondary]) {
      if (!window) continue
      const { used_percent: pct, window_minutes: minutes, resets_at: reset } = window
      if (minutes !== 300 && minutes !== 10080) continue
      if (!Number.isFinite(pct) || pct < 0 || pct > 100 || !Number.isSafeInteger(reset)) continue
      const date = new Date(reset * 1000)
      if (!(date.getTime() > now)) continue
      status[minutes === 300 ? 'fiveHour' : 'sevenDay'] = {
        utilization: pct,
        resetsAt: date.toISOString(),
      }
    }
    if (!status.fiveHour && !status.sevenDay) return
    if (now - fetchedAt > HOUR) status.stale = true
    return status
  } catch {
    // A primeira linha pode estar cortada e a última ainda em escrita.
    return
  }
}

async function lastLimits(path: string, now: number) {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const start = Math.max(0, size - TAIL_BYTES)
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      const status = parseLimits(lines[i], now)
      if (status) return status
    }
  } finally {
    await file.close()
  }
}

// Nunca envia conversas ou credenciais ao renderer. Todas as sessões da CLI
// compartilham a mesma cota, portanto vale a amostra mais recente, sem somar.
export async function readCodexUsage(): Promise<UsageStatus> {
  const now = Date.now()
  let latest: UsageStatus | undefined
  for (const file of await recentSessions(now)) {
    if (latest && file.mtime < latest.fetchedAt) break
    const status = await lastLimits(file.path, now).catch(() => undefined)
    if (status && (!latest || status.fetchedAt > latest.fetchedAt)) latest = status
  }
  return latest ?? { state: 'error', fetchedAt: now }
}
