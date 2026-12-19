import { readdirSync, readFileSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { perfCount } from './perf-probe'

export const SESSIONS_ROOT = join(homedir(), '.claude', 'sessions')

// Fonte primária de status/name/updatedAt: ~/.claude/sessions/<pid>.json (um por
// processo, atualizado ao vivo pelo Claude Code). É leve (~300B) e preciso.
interface CcSessionFile {
  pid?: number
  sessionId?: string
  cwd?: string
  status?: 'busy' | 'idle' | 'waiting' | 'shell' | null
  name?: string | null
  updatedAt?: number
  // Epoch ms de quando o processo abriu a sessão (2.1.29x grava junto do pid).
  startedAt?: number
  // Campo 22 de /proc/<pid>/stat (starttime, em ticks) do processo que escreveu.
  procStart?: string
  // Quando o status atual começou (epoch ms) — o updatedAt muda por outros campos.
  statusUpdatedAt?: number
}

export interface IndexEntry {
  pid: number
  procStart: string | null
  status: CcSessionFile['status']
  name: string | null
  cwd: string | null
  updatedAt: number | null
  statusUpdatedAt: number | null
  startedAt: number | null
}

type ParsedSession = { id: string; entry: IndexEntry }

function parseSession(text: string): ParsedSession | null {
  const data = JSON.parse(text) as CcSessionFile
  if (!data?.sessionId || typeof data.pid !== 'number') return null
  return {
    id: data.sessionId,
    entry: {
      pid: data.pid,
      procStart: typeof data.procStart === 'string' ? data.procStart : null,
      status: data.status ?? null,
      name: data.name ?? null,
      cwd: data.cwd ?? null,
      updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : null,
      statusUpdatedAt: typeof data.statusUpdatedAt === 'number' ? data.statusUpdatedAt : null,
      startedAt: typeof data.startedAt === 'number' ? data.startedAt : null,
    },
  }
}

// Guardas síncronas de posse/retomada precisam de uma leitura direta antes da ação.
export function buildSessionsFileIndex(): Map<string, IndexEntry> {
  const index = new Map<string, IndexEntry>()
  let files: string[]
  try {
    files = readdirSync(SESSIONS_ROOT)
  } catch {
    return index
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    try {
      const row = parseSession(readFileSync(join(SESSIONS_ROOT, file), 'utf8'))
      if (row) index.set(row.id, row.entry)
    } catch {
      // O processo pode ter saído ou estar no meio de uma escrita.
    }
  }
  return index
}

type CachedSession = ParsedSession & { version: string }
let cache = new Map<string, CachedSession>()
let generation = 0

async function readSession(file: string): Promise<CachedSession | null> {
  const path = join(SESSIONS_ROOT, file)
  try {
    const info = await stat(path, { bigint: true })
    if (!info.isFile()) return null
    // Troca atômica ou reescrita com o mesmo mtime também invalida a entrada.
    const version = `${info.ino}:${info.mtimeNs}:${info.ctimeNs}:${info.size}`
    const known = cache.get(file)
    if (known?.version === version) return known
    perfCount('sessionsIndex.reads')
    const row = parseSession(await readFile(path, 'utf8'))
    return row && { ...row, version }
  } catch {
    // Nunca devolver a versão antiga de um arquivo removido ou parcial.
    return null
  }
}

// Uma varredura por snapshot, sem TTL. Limita descritores abertos e mantém a
// ordem do readdir mesmo se dois PIDs usarem o mesmo sessionId.
export async function buildSessionsFileIndexAsync(): Promise<Map<string, IndexEntry>> {
  const scan = ++generation
  const index = new Map<string, IndexEntry>()
  const next = new Map<string, CachedSession>()
  let files: string[]
  try {
    files = (await readdir(SESSIONS_ROOT)).filter((file) => file.endsWith('.json'))
  } catch {
    files = []
  }
  const batchSize = 32
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize)
    const rows = await Promise.all(batch.map(readSession))
    rows.forEach((row, j) => {
      if (!row) return
      next.set(batch[j], row)
      index.set(row.id, { ...row.entry })
    })
  }
  // Uma leitura mais lenta não pode ressuscitar arquivos removidos pela seguinte.
  if (generation === scan) cache = next
  return index
}
