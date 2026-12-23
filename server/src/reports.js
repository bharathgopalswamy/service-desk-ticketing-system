import { hoursBetween } from "./db.js";

/**
 * Service desk reporting queries — the numbers a support lead looks at
 * every week. Written as plain SQL so each one can be explained and
 * reused in a BI tool such as Power BI.
 */
export function createReports(db, { now = () => new Date() } = {}) {
  async function countBy(column) {
    const rows = await db.all(`SELECT ${column} AS key, COUNT(*) AS count FROM tickets GROUP BY ${column} ORDER BY ${column}`);
    return Object.fromEntries(rows.map((row) => [row.key, row.count]));
  }

  async function summary() {
    const nowIso = now().toISOString();

    const totals = await db.get(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status NOT IN ('Resolved', 'Closed') THEN 1 ELSE 0 END) AS open,
        SUM(CASE WHEN on_hold_since IS NOT NULL THEN 1 ELSE 0 END) AS "onHold",
        -- Breached = resolved late, or still open past the due time.
        -- A ticket On Hold is judged at the moment its hold started
        -- (its SLA clock is stopped), not at the current time.
        SUM(CASE
              WHEN resolved_at IS NOT NULL AND resolved_at > resolve_due_at THEN 1
              WHEN resolved_at IS NULL AND status <> 'Closed'
                   AND COALESCE(on_hold_since, ?) > resolve_due_at THEN 1
              ELSE 0 END) AS breached,
        -- Total time tickets have spent waiting on hold (finished holds).
        ROUND(SUM(sla_paused_ms) / 3600000.0, 2) AS "slaPausedHours",
        -- Average hours from creation to resolution.
        ROUND(AVG(CASE WHEN resolved_at IS NOT NULL
                       THEN ${hoursBetween(db, "resolved_at", "created_at")} END), 2)
          AS "avgResolutionHours"
      FROM tickets`, [nowIso]);

    const resolved = await db.get(`
      SELECT COUNT(*) AS resolved,
             SUM(CASE WHEN resolved_at <= resolve_due_at THEN 1 ELSE 0 END) AS "onTime"
      FROM tickets WHERE resolved_at IS NOT NULL`);

    // Knowledge base use: how many resolved tickets had an article linked,
    // and which articles were used most. Archived articles still count
    // (they helped when they were linked).
    const kb = await db.get(`
      SELECT
        (SELECT COUNT(*) FROM kb_articles WHERE status = 'published') AS articles,
        COUNT(*) AS resolved,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM ticket_articles ta WHERE ta.ticket_id = t.id) THEN 1 ELSE 0 END)
          AS "resolvedWithArticle"
      FROM tickets t WHERE t.resolved_at IS NOT NULL`);
    const topArticles = await db.all(`
      SELECT a.id, a.title, a.audience, COUNT(*) AS links
      FROM ticket_articles ta JOIN kb_articles a ON a.id = ta.article_id
      GROUP BY a.id ORDER BY links DESC, a.id LIMIT 5`);

    return {
      total: totals.total,
      open: totals.open ?? 0,
      onHold: totals.onHold ?? 0,
      breached: totals.breached ?? 0,
      avgResolutionHours: totals.avgResolutionHours,
      slaPausedHours: totals.slaPausedHours ?? 0,
      slaCompliancePercent: resolved.resolved
        ? Math.round((resolved.onTime / resolved.resolved) * 1000) / 10
        : null,
      byStatus: await countBy("status"),
      byPriority: await countBy("priority"),
      byCategory: await countBy("category"),
      knowledge: {
        articles: kb.articles,
        resolvedWithArticle: kb.resolvedWithArticle ?? 0,
        // Share of resolved tickets with at least one linked article.
        linkedResolutionPercent: kb.resolved
          ? Math.round(((kb.resolvedWithArticle ?? 0) / kb.resolved) * 1000) / 10
          : null,
        topArticles,
      },
    };
  }

  return { summary };
}
