/**
 * Service desk reporting queries — the numbers a support lead looks at
 * every week. Written as plain SQL so each one can be explained and
 * reused in a BI tool such as Power BI.
 */
export function createReports(db, { now = () => new Date() } = {}) {
  function countBy(column) {
    return Object.fromEntries(
      db.prepare(`SELECT ${column} AS key, COUNT(*) AS count FROM tickets GROUP BY ${column}`)
        .all()
        .map((row) => [row.key, row.count])
    );
  }

  function summary() {
    const nowIso = now().toISOString();

    const totals = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status NOT IN ('Resolved', 'Closed') THEN 1 ELSE 0 END) AS open,
        SUM(CASE WHEN on_hold_since IS NOT NULL THEN 1 ELSE 0 END) AS onHold,
        -- Breached = resolved late, or still open past the due time.
        -- A ticket On Hold is judged at the moment its hold started
        -- (its SLA clock is stopped), not at the current time.
        SUM(CASE
              WHEN resolved_at IS NOT NULL AND resolved_at > resolve_due_at THEN 1
              WHEN resolved_at IS NULL AND status <> 'Closed'
                   AND COALESCE(on_hold_since, ?) > resolve_due_at THEN 1
              ELSE 0 END) AS breached,
        -- Total time tickets have spent waiting on hold (finished holds).
        ROUND(SUM(sla_paused_ms) / 3600000.0, 2) AS slaPausedHours,
        -- Average hours from creation to resolution (julianday returns days).
        ROUND(AVG(CASE WHEN resolved_at IS NOT NULL
                       THEN (julianday(resolved_at) - julianday(created_at)) * 24 END), 2)
          AS avgResolutionHours
      FROM tickets`).get(nowIso);

    const resolved = db.prepare(`
      SELECT COUNT(*) AS resolved,
             SUM(CASE WHEN resolved_at <= resolve_due_at THEN 1 ELSE 0 END) AS onTime
      FROM tickets WHERE resolved_at IS NOT NULL`).get();

    // Knowledge base use: how many resolved tickets had an article linked,
    // and which articles were used most. Archived articles still count
    // (they helped when they were linked).
    const kb = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM kb_articles WHERE status = 'published') AS articles,
        COUNT(*) AS resolved,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM ticket_articles ta WHERE ta.ticket_id = t.id) THEN 1 ELSE 0 END)
          AS resolvedWithArticle
      FROM tickets t WHERE t.resolved_at IS NOT NULL`).get();
    const topArticles = db.prepare(`
      SELECT a.id, a.title, a.audience, COUNT(*) AS links
      FROM ticket_articles ta JOIN kb_articles a ON a.id = ta.article_id
      GROUP BY a.id ORDER BY links DESC, a.id LIMIT 5`).all().map((row) => ({ ...row }));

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
      byStatus: countBy("status"),
      byPriority: countBy("priority"),
      byCategory: countBy("category"),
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
