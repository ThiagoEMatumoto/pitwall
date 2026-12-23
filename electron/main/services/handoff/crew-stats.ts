import { getDb } from '../db'

// Count handoffs, not retries. A report is a child's claim, not proof of
// acceptance by the mother. No transcript, prompt or repository identifiers.
export function codexCrewStats(now = Date.now()) {
  const windowDays = 7
  const counts = getDb()
    .prepare(
      `
    WITH crew AS (
      SELECT h.status,
        EXISTS (SELECT 1 FROM handoff_wake_deliveries w
          WHERE w.handoff_id = h.id AND w.reason = 'stalled') AS stalled,
        (SELECT count(*) FROM handoff_events e
          WHERE e.handoff_id = h.id AND e.event = 'report_rejected') AS rejections
      FROM handoffs h JOIN sessions s ON s.id = h.child_session_id
      WHERE s.provider = 'codex' AND h.created_at >= ? AND h.created_at <= ?
    )
    SELECT count(*) AS children,
      count(*) FILTER (WHERE status = 'done') AS reported,
      count(*) FILTER (WHERE status = 'failed') AS failed,
      count(*) FILTER (WHERE status = 'interrupted') AS interrupted,
      count(*) FILTER (WHERE status = 'needs_input') AS needsInput,
      count(*) FILTER (WHERE stalled) AS stalled,
      count(*) FILTER (WHERE stalled AND status = 'done') AS reportedAfterStall,
      coalesce(sum(rejections), 0) AS rejectedReports
    FROM crew
  `,
    )
    .get(now - windowDays * 86_400_000, now) as Record<string, number>
  return { windowDays, ...counts }
}
