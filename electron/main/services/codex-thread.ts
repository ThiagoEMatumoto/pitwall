import { constants, readdirSync } from 'node:fs'
import { open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openCodexFiles, type OpenCodexFiles } from './codex-open-rollouts'
import { getDb } from './db'
import { parseSpawnArgs } from './spawn-args'
import { preferredSessionTitle } from '../../../shared/session-title'
import type { CodexHistoryItem, Session } from '../../../shared/types/ipc'

export interface CodexOrigin {
  session: string
  started: number
}
type Row = {
  id: string
  repo_id: string | null
  feature_id: string | null
  title: string | null
  title_source: Session['titleSource']
  auto_title: string | null
  project: string | null
  started_at: number
  launch_json: string | null
  spawn_args: string | null
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const select = `SELECT s.id,s.repo_id,s.feature_id,s.title,s.title_source,s.auto_title,
  s.started_at,s.launch_json,s.spawn_args,
  r.label AS project FROM sessions s LEFT JOIN repos r ON r.id=s.repo_id WHERE s.provider='codex'`

// O originator é gravado pela CLI no cabeçalho, fora do texto da conversa.
// A primeira sessão continua sendo a origem após um ou mais resumes.
export function codexOriginator(session: string): string {
  return 'pitwall_' + session.replaceAll('-', '_')
}

export function codexOrigin(
  row: Pick<Row, 'launch_json' | 'id' | 'started_at'>,
): CodexOrigin | null {
  try {
    const o = row.launch_json
      ? JSON.parse(row.launch_json).codexOrigin
      : { session: row.id, started: row.started_at }
    return typeof o.session === 'string' && uuid.test(o.session) && Number.isSafeInteger(o.started)
      ? o
      : null
  } catch {
    return null
  }
}

function nativeThread(row: Row) {
  try {
    if (!row.launch_json) return null
    const { codexThreadId: id, codexEmpty } = JSON.parse(row.launch_json)
    return typeof id === 'string' && uuid.test(id) ? { id, empty: codexEmpty === true } : null
  } catch {
    return null
  }
}

interface Meta {
  id: string
  cwd: string
  originator: unknown
  source: unknown
  parent: boolean
  forked: boolean
}
type Thread = {
  path: string
  id: string
  cwd: string
  marker: string
  source: string
  forked: boolean
}
// undefined = a primeira linha ainda não está completa no disco.
async function meta(path: string): Promise<Meta | null | undefined> {
  if ((await realpath(path)) !== path) return null
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) return null
    const { buffer, bytesRead } = await file.read(Buffer.alloc(128 * 1024), 0, 128 * 1024, 0)
    const end = buffer.subarray(0, bytesRead).indexOf(10)
    if (end < 0) return undefined
    const { type, payload: p } = JSON.parse(buffer.toString('utf8', 0, end))
    if (
      type !== 'session_meta' ||
      typeof p.id !== 'string' ||
      !uuid.test(p.id) ||
      !path.endsWith('-' + p.id + '.jsonl') ||
      typeof p.cwd !== 'string'
    )
      return null
    return {
      id: p.id,
      cwd: p.cwd,
      originator: p.originator,
      source: p.source,
      parent: !!p.parent_thread_id,
      forked: !!p.forked_from_id,
    }
  } finally {
    await file.close()
  }
}

// Só as conversas abertas pelo Pitwall, fora as dos subagentes.
async function header(path: string): Promise<Thread | null | undefined> {
  const read = await meta(path)
  if (!read) return read
  const { id, cwd, originator, source, parent, forked } = read
  if (parent || (source !== 'cli' && source !== 'vscode')) return null
  if (typeof originator !== 'string' || !originator.startsWith('pitwall_')) return null
  return { path, id, cwd, marker: originator, source, forked }
}

// Uma leitura compartilhada por dia de abertura, inclusive com várias abas.
// Apenas os cabeçalhos são examinados. Uma pasta igual nunca decide a seleção.
const days = new Map<string, { until: number; index: Promise<Thread[]> }>()
async function indexDay(dir: string): Promise<Thread[]> {
  const cached = days.get(dir)
  if (cached && cached.until > Date.now()) return cached.index
  const index = (async () => {
    const names = (await readdir(dir, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((n) => /^rollout-[0-9T-]+[a-f0-9-]+\.jsonl$/.test(n))
      .sort()
      .slice(-512)
    const threads: Thread[] = []
    for (let i = 0; i < names.length; i += 6) {
      const batch = await Promise.all(
        names.slice(i, i + 6).map((n) => header(join(dir, n)).catch(() => null)),
      )
      for (const item of batch) if (item) threads.push(item)
    }
    return threads
  })()
  if (days.size >= 64) days.delete(days.keys().next().value!)
  days.set(dir, { until: Date.now() + 5000, index })
  return index
}

function codexDir(name: string): string {
  return join(process.env.CODEX_HOME || join(homedir(), '.codex'), name)
}
const sessionsDir = (): string => codexDir('sessions')

function dayDir(root: string, at: number, offset: number): string {
  const d = new Date(at)
  d.setDate(d.getDate() + offset)
  return join(
    root,
    String(d.getFullYear()),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  )
}

const found = new Map<string, Thread>()
export async function findCodexThread(
  o: CodexOrigin,
  cwd: string,
  nativeThreadId?: string,
): Promise<Thread | null> {
  try {
    const root = await realpath(sessionsDir())
    const marker = codexOriginator(o.session)
    const matches = (t: Thread) =>
      !t.forked &&
      t.marker === marker &&
      (nativeThreadId ? t.id === nativeThreadId : t.source === 'cli')
    const key = join(root, marker, nativeThreadId ?? 'cli')
    const expected = await realpath(cwd)
    const prior = found.get(key)
    if (prior) {
      const fresh = await header(prior.path)
      return fresh &&
        matches(fresh) &&
        fresh.id === prior.id &&
        (await realpath(fresh.cwd)) === expected
        ? fresh
        : null
    }
    const candidates: Thread[] = []
    for (const offset of [0, 1]) {
      candidates.push(...(await indexDay(dayDir(root, o.started, offset))).filter(matches))
    }
    if (candidates.length !== 1) return null
    const match = await header(candidates[0].path)
    if (!match || !matches(match) || (await realpath(match.cwd)) !== expected) return null
    if (found.size >= 256) found.delete(found.keys().next().value!)
    found.set(key, match)
    return match
  } catch {
    return null
  }
}

function lookup(id: string) {
  if (typeof id !== 'string' || !uuid.test(id)) return null
  const row = getDb()
    .prepare(select + ' AND s.id=?')
    .get(id) as Row | undefined
  if (!row) return null
  const o = codexOrigin(row)
  const args = parseSpawnArgs(row.spawn_args)
  return o && args?.cwd ? { row, o, args, cwd: args.cwd } : null
}

export async function codexTranscriptPath(sessionId: string): Promise<string | null> {
  const item = lookup(sessionId)
  if (!item) return null
  const threadId = item.args.codexNative ? nativeThread(item.row)?.id : undefined
  if (item.args.codexNative && !threadId) return null
  return (await findCodexThread(item.o, item.cwd, threadId))?.path ?? null
}

// Os cabeçalhos já lidos: a CLI grava o dela uma vez, na criação do arquivo.
const headers = new Map<string, Thread | null>()
async function threadsSince(started: number): Promise<Thread[]> {
  const root = await realpath(sessionsDir())
  const first = dayDir(root, started, 0)
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter(
    (e) => e.isFile() && e.name.endsWith('.jsonl') && e.parentPath >= first,
  )
  const threads: Thread[] = []
  for (let i = 0; i < files.length; i += 6) {
    const batch = files.slice(i, i + 6).map(async (file) => {
      const path = join(file.parentPath, file.name)
      const known = headers.get(path)
      if (known !== undefined) return known
      const read = await header(path).catch(() => undefined)
      if (read !== undefined) headers.set(path, read)
      return read
    })
    for (const thread of await Promise.all(batch)) if (thread) threads.push(thread)
  }
  return threads
}

// Subagente tem pai, ou a origem dele no lugar de um nome ('cli', 'vscode').
// `codex exec` e `codex mcp-server` rodam sem tela, dentro de uma conversa.
const isNested = ({ parent, source }: Meta) =>
  parent ||
  source === 'exec' ||
  source === 'mcp' ||
  (typeof source === 'object' && source !== null && 'subagent' in source)

// A conversa principal entre os rollouts abertos. Um que não dá para ler pode ser ela.
// Depois de um /new só a trava da conversa nova abre: o rollout dela vem no primeiro
// turno, e até lá o único aberto é o da anterior, que já saiu da tela.
async function mainThread({
  rollouts: paths,
  locks,
}: OpenCodexFiles): Promise<string | 'ambiguous' | null> {
  if (locks.some((id) => !paths.some((path) => path.includes(`-${id}.jsonl`)))) return 'ambiguous'
  const read = await Promise.all(paths.map((path) => meta(path).catch(() => null)))
  if (read.some((m) => !m)) return 'ambiguous'
  const mains = (read as Meta[]).filter((m) => !isNested(m))
  if (mains.length > 1) return 'ambiguous'
  return mains[0]?.id ?? null
}

// Sem o processo para perguntar: o /new, o /fork e a edição de uma mensagem antiga abrem
// outra conversa com a marca da mesma sessão, em qualquer dia, e nada diz qual está na
// tela.
async function markedThread(
  sessionId: string,
  { o, cwd }: { o: CodexOrigin; cwd: string },
): Promise<string | 'undecidable' | null> {
  // Retomada, a sessão tem marca própria; a conversa retomada guarda a da origem.
  const markers = [codexOriginator(o.session), codexOriginator(sessionId)]
  const mine = (await threadsSince(o.started)).filter(
    (t) => t.source === 'cli' && markers.includes(t.marker),
  )
  if (mine.length > 1) return 'undecidable'
  const [thread] = mine
  if (!thread || thread.forked) return null
  return (await realpath(thread.cwd)) === (await realpath(cwd)) ? thread.id : null
}

// A conversa aberta num Terminal do Pitwall, para ENTREGAR uma mensagem. Quem diz é o
// processo do Codex (`ptyPid` = o da PTY), com ou sem a marca da sessão: o /resume abre uma
// conversa de outra origem.
// 'ambiguous' = passageiro: o Codex está abrindo ou trocando de conversa, e segundos ou um
// primeiro turno resolvem. 'undecidable' = sem o processo para perguntar, e as marcas no
// disco não desempatam mais. null = outro provedor, Chat nativo, processo encerrado, ou
// nenhum turno ainda numa CLI sem travas.
export async function codexTerminalThread(
  sessionId: string,
  ptyPid: number | null,
  procRoot = '/proc',
): Promise<{ threadId: string; cwd: string } | 'ambiguous' | 'undecidable' | null> {
  const item = lookup(sessionId)
  if (!item || item.args.codexNative || ptyPid === null) return null
  try {
    const [sessions, locks] = await Promise.all(
      ['sessions', 'thread-writer-locks'].map(codexDir).map((d) => realpath(d).catch(() => d)),
    )
    const open = openCodexFiles(ptyPid, { sessions, locks }, procRoot)
    const thread = open ? await mainThread(open) : await markedThread(sessionId, item)
    if (thread === null || thread === 'ambiguous' || thread === 'undecidable') return thread
    return { threadId: thread, cwd: item.cwd }
  } catch {
    return null
  }
}

const uuidV7 = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/
const rollouts = new Map<string, string>()

// O rollout de uma conversa cujo id já é conhecido. Síncrono porque a prova de entrega
// roda no tick da fila e no boot. O UUIDv7 leva o instante de criação, que é a pasta
// do arquivo; ids v4 (claude) nunca são procurados.
export function codexRolloutPath(threadId: string): string | null {
  if (!uuidV7.test(threadId)) return null
  const known = rollouts.get(threadId)
  if (known) return known
  const at = parseInt(threadId.slice(0, 8) + threadId.slice(9, 13), 16)
  for (const offset of [0, -1, 1]) {
    const dir = dayDir(sessionsDir(), at, offset)
    try {
      const file = readdirSync(dir, { withFileTypes: true }).find(
        (e) => e.isFile() && e.name.endsWith(`-${threadId}.jsonl`),
      )
      if (!file) continue
      rollouts.set(threadId, join(dir, file.name))
      return join(dir, file.name)
    } catch {
      // Sem a pasta do dia não há rollout nela.
    }
  }
  return null
}

function rows(): Row[] {
  return getDb()
    .prepare(select + ' ORDER BY s.started_at DESC')
    .all() as Row[]
}

// As outras sessões do Pitwall que abriram esta mesma conversa (cada retomada cria uma).
export function codexPriorSessions(sessionId: string): string[] {
  const item = lookup(sessionId)
  if (!item) return []
  return rows()
    .filter((r) => r.id !== sessionId && codexOrigin(r)?.session === item.o.session)
    .map((r) => r.id)
}

// On resume the name is prefilled even if it was only the repository label.
// Preserve the source so the label never becomes a manual override.
export function saveCodexSessionTitle(
  sessionId: string,
  name: string,
  { manual, previousId }: { manual?: boolean; previousId?: string },
): Session['titleSource'] {
  const db = getDb()
  if (previousId) {
    const row = db
      .prepare(
        `UPDATE sessions SET title = ?,
           (title_source, auto_title, auto_title_source, auto_title_at) = (
             SELECT CASE WHEN s.title_source IS NULL AND s.auto_title IS NULL
                              AND trim(s.title) <> '' AND s.title <> coalesce(r.label, 'Sessão rápida')
                         THEN 'manual' ELSE s.title_source END,
                    s.auto_title, s.auto_title_source, s.auto_title_at
             FROM sessions s LEFT JOIN repos r ON r.id = s.repo_id
             WHERE s.id = ? AND s.provider = 'codex'
           )
         WHERE id = ? RETURNING title_source`,
      )
      .get(name, previousId, sessionId) as Pick<Row, 'title_source'>
    return row.title_source
  }
  const source = manual ? 'manual' : null
  db.prepare('UPDATE sessions SET title = ?, title_source = ? WHERE id = ?').run(
    name,
    source,
    sessionId,
  )
  return source
}

export async function codexHistory(
  running: (id: string) => boolean,
  repoId?: string,
): Promise<CodexHistoryItem[]> {
  // Uma sessão recém-encerrada já pode ter publicado o primeiro turno.
  days.clear()
  const all = rows()
  const seen = new Set(all.filter((r) => running(r.id)).map((r) => codexOrigin(r)?.session))
  const history: CodexHistoryItem[] = []
  for (const row of all) {
    const o = codexOrigin(row)
    if (!o || seen.has(o.session)) continue
    seen.add(o.session)
    if (repoId !== undefined && row.repo_id !== repoId) continue
    const args = parseSpawnArgs(row.spawn_args)
    history.push({
      sessionId: row.id,
      title:
        preferredSessionTitle({
          manualTitle: row.title_source === 'manual' ? row.title : null,
          autoTitle: row.auto_title,
          isChild: args?.handoffChild,
        }) ??
        (row.title || row.project || 'Sessão rápida'),
      project: row.project,
      startedAt: row.started_at,
      available:
        !!args?.cwd &&
        (args.codexNative ? !!nativeThread(row) : !!(await findCodexThread(o, args.cwd))),
    })
  }
  return history
}

export async function codexResumeTarget(
  id: string,
  running: (id: string) => boolean,
  source?: 'workspace',
) {
  const saved = lookup(id)
  // A crash or failed spawn can leave open_panes one launch behind. Keep the
  // history picker strict, but recover saved tabs by their original marker.
  const latest =
    source === 'workspace' && saved
      ? rows().find((r) => codexOrigin(r)?.session === saved.o.session)
      : null
  const item = latest && latest.id !== id ? lookup(latest.id) : saved
  const native = item?.args.codexNative ? nativeThread(item.row) : null
  const threadId = item?.args.codexNative
    ? native?.id
    : item && (await findCodexThread(item.o, item.cwd))?.id
  if (!threadId || !item) throw new Error('Conversa do Codex indisponível neste perfil.')
  const prior = rows().filter((r) => codexOrigin(r)?.session === item.o.session)
  if (prior.some((r) => running(r.id))) throw new Error('Esta conversa já está aberta no Pitwall.')
  if (prior[0]?.id !== item.row.id)
    throw new Error('Atualize a lista antes de retomar esta conversa.')
  // Codex only persists a thread after the first turn. Never replace an
  // unavailable conversation unless we know no turn was submitted.
  const empty = native?.empty ?? false
  return { ...item, threadId, empty, prior: prior.map((r) => r.id) }
}
