import { stat } from 'node:fs/promises'
import type {
  AgentProviderId,
  CodexHistoryItem,
  LiveSessionInfo,
  SessionHistoryIdentity,
  SessionSummary,
} from '../../../shared/types/ipc'
import { preferredSessionTitle } from '../../../shared/session-title'
import { codexHistory, codexOrigin } from '../services/codex-thread'
import { getDb } from '../services/db'
import { readMotherPinKeys } from '../services/mother-pins-store'
import {
  buildSessionsFileIndexAsync,
  isPidAlive,
  mapStatus,
  ptyStatusFor,
  readHistoryTitle,
  type IndexEntry,
} from '../services/session-activity'
import { readHierarchyLinks, type GraphHierarchyLink } from '../services/session-graph'
import { transcriptIndex } from '../services/transcript-index'
import { mapLiveSessionRepo, type LiveSessionJoinRow } from './live-session-mapping'

type Row = Omit<LiveSessionJoinRow, 'cc_session_id'> & {
  id: string
  cc_session_id: string | null
  provider: AgentProviderId
  feature_id: string | null
  launch_json: string | null
  started_at: number
  ended_at: number | null
}

// Read the full lineage even for a single repository. A child may be elsewhere,
// and a resume creates a new row while the handoff can still point to the old one.
async function historyIndex(running: Set<string>, codexOnly = false) {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT s.id, s.cc_session_id, s.provider, s.feature_id, s.launch_json,
            s.title AS session_title, s.title_source AS session_title_source,
            s.auto_title AS session_auto_title, s.auto_title_source AS session_auto_title_source,
            s.started_at, s.ended_at,
            r.id AS repo_id, r.project_id AS repo_project_id, r.label AS repo_label,
            r.path AS repo_path, r.role AS repo_role, r.link_kind AS repo_link_kind,
            r.source AS repo_source, r.position AS repo_position, r.created_at AS repo_created_at,
            p.name AS project_name, p.icon AS project_icon, p.color AS project_color
       FROM sessions s
       LEFT JOIN repos r ON r.id = s.repo_id
       LEFT JOIN projects p ON p.id = r.project_id
      ORDER BY s.started_at DESC`,
    )
    .all() as Row[]
  const links = readHierarchyLinks(db, rows, new Map())
  const pins = readMotherPinKeys(db)
  const conversations = new Map<string, Row>()
  const keyOf = new Map<string, string>()
  const mothers = new Set<string>()
  const children = new Map<string, GraphHierarchyLink>()
  for (const row of rows) {
    const key =
      row.provider === 'codex'
        ? 'codex:' + (codexOrigin(row)?.session ?? row.id)
        : (row.cc_session_id ?? row.id)
    keyOf.set(row.id, key)
    if (pins.has(row.cc_session_id ?? row.id)) mothers.add(key)
    const latest = conversations.get(key)
    if (!latest || running.has(row.id)) {
      conversations.set(key, row)
    } else {
      latest.feature_id ??= row.feature_id
      if (!latest.session_title && row.session_title) {
        latest.session_title = row.session_title
        latest.session_title_source = row.session_title_source
      }
    }
  }
  for (const [id, link] of links) {
    const key = keyOf.get(id)!
    if (key === keyOf.get(link.motherSessionId)) continue
    const previous = children.get(key)
    if (!previous || (previous.createdAt ?? 0) < (link.createdAt ?? 0)) children.set(key, link)
  }
  for (const link of children.values()) mothers.add(keyOf.get(link.motherSessionId)!)

  // Early Claude sessions can have a name only in their transcript. Resolve
  // each such mother once, including mothers outside the current repository.
  const unnamed = [...mothers]
    .map((key) => conversations.get(key))
    .filter(
      (row): row is Row => !!row?.cc_session_id && !row.session_title && !row.session_auto_title,
    )
  if (!codexOnly || unnamed.length) await transcriptIndex.refresh()
  for (const row of unnamed) {
    const info = await claudeInfo(row, running.has(row.id))
    row.session_title = info?.name ?? null
  }

  function identity(sessionId: string): SessionHistoryIdentity {
    const key = keyOf.get(sessionId)!
    const row = conversations.get(key)!
    const link = children.get(key)
    const motherKey = link && keyOf.get(link.motherSessionId)
    const mother = motherKey && conversations.get(motherKey)
    return {
      provider: row.provider,
      isMother: mothers.has(key),
      isChild: !!link,
      motherTitle: mother
        ? (displayTitle(mother, children.has(motherKey!)) ?? link?.motherTitle)
        : null,
    }
  }
  return { conversations, identity }
}

function displayTitle(row: Row, isChild?: boolean) {
  return (
    preferredSessionTitle({
      manualTitle: row.session_title_source === 'manual' ? row.session_title : null,
      autoTitle: row.session_auto_title,
      isChild,
    }) ?? row.session_title
  )
}

export async function listCodexHistory(running: Set<string>): Promise<CodexHistoryItem[]> {
  const [{ identity }, items] = await Promise.all([
    historyIndex(running, true),
    codexHistory((id) => running.has(id)),
  ])
  return items.map((item) => ({ ...item, ...identity(item.sessionId) }))
}

async function claudeInfo(row: Row, live: boolean, index?: IndexEntry) {
  const path = row.cc_session_id && transcriptIndex.lookup(row.cc_session_id)
  const file = path ? await stat(path).catch(() => null) : null
  if (!live && !file?.isFile()) return null
  const indexed = index && isPidAlive(index.pid) ? index : null
  let name = live ? indexed?.name : null
  if (
    !name &&
    file?.isFile() &&
    path &&
    !(row.session_title_source === 'manual' && row.session_title) &&
    !row.session_auto_title
  ) {
    name = await readHistoryTitle(path, file).catch(() => null)
  }
  return {
    name,
    status: indexed ? mapStatus(indexed.status) : ('idle' as const),
    lastActivityAt: (live ? indexed?.updatedAt : row.ended_at) ?? file?.mtimeMs ?? row.started_at,
  }
}

type Item = { row: Row; summary: SessionSummary }

async function listHistory(running: Set<string>, repoId?: string): Promise<Item[]> {
  const [{ conversations, identity }, codex, live] = await Promise.all([
    historyIndex(running),
    codexHistory((id) => running.has(id), repoId),
    repoId === undefined ? undefined : buildSessionsFileIndexAsync(),
  ])
  const rows = [...conversations.values()].filter((row) =>
    repoId === undefined ? !running.has(row.id) : row.repo_id === repoId,
  )
  const codexById = new Map(codex.map((item) => [item.sessionId, item]))
  const result: Item[] = []
  async function add(row: Row) {
    const isLive = running.has(row.id)
    const isCodex = row.provider === 'codex'
    const ccSessionId = row.cc_session_id ?? row.id
    const thread = codexById.get(row.id)
    const claude = isCodex ? null : await claudeInfo(row, isLive, live?.get(ccSessionId))
    if (!isLive && !thread && !claude) return
    const roles = identity(row.id)
    const status = isLive ? (isCodex ? ptyStatusFor(row.id) : claude?.status) : 'ended'
    const summary: SessionSummary = {
      ...roles,
      id: row.id,
      ccSessionId,
      featureId: row.feature_id,
      name: thread?.title ?? claude?.name ?? displayTitle(row, roles.isChild),
      title: row.session_title,
      isLive,
      isResumable: !isLive && (thread?.available ?? !!claude),
      status: !isLive ? 'ended' : status === 'waiting' || status === 'working' ? status : 'idle',
      lastActivityAt: claude?.lastActivityAt ?? row.ended_at ?? row.started_at,
    }
    result.push({ row, summary })
  }
  // Limit open files and let the event loop handle input between batches.
  for (let i = 0; i < rows.length; i += 16) await Promise.all(rows.slice(i, i + 16).map(add))
  return result.sort((a, b) => (b.summary.lastActivityAt ?? 0) - (a.summary.lastActivityAt ?? 0))
}

export async function listRepoSessions(
  running: Set<string>,
  repoId: string,
): Promise<SessionSummary[]> {
  return (await listHistory(running, repoId)).map(({ summary }) => summary)
}

export async function listEndedSessions(running: Set<string>): Promise<LiveSessionInfo[]> {
  return (await listHistory(running)).map(({ row, summary }) => ({
    ...mapLiveSessionRepo({ ...row, cc_session_id: summary.ccSessionId }),
    ...summary,
    title: row.session_title_source === 'manual' ? row.session_title : null,
    titleSource: row.session_title_source,
    autoTitle: summary.isChild ? null : row.session_auto_title,
    autoTitleSource: row.session_auto_title_source,
    lastText: null,
  }))
}
