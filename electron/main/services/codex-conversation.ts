import { getDb } from './db'

// As linhas da mesma conversa do Codex, da mais nova para a mais antiga. Cada
// retomada abre uma linha, e todas guardam a sessão que abriu a conversa em
// launch_json.codexOrigin. É o papel do cc_session_id no Claude. Vazio = a sessão
// não é do Codex.
export function codexConversationIds(sessionId: string): string[] {
  const rows = getDb()
    .prepare(
      `WITH codex AS (
         SELECT id, started_at,
                CASE WHEN json_valid(launch_json)
                     THEN COALESCE(json_extract(launch_json, '$.codexOrigin.session'), id)
                     ELSE id END AS origin
           FROM sessions WHERE provider = 'codex')
       SELECT other.id AS id FROM codex mine JOIN codex other ON other.origin = mine.origin
        WHERE mine.id = ? ORDER BY other.started_at DESC`,
    )
    .all(sessionId) as { id: string }[]
  return rows.map((row) => row.id)
}
