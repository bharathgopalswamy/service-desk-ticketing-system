import { useEffect, useState } from "react";
import { api, exportUrl } from "../api.js";

function Stat({ label, value, hint }) {
  return (
    <div className="stat">
      <span className="stat-value">{value ?? "—"}</span>
      <span className="stat-label">{label}</span>
      {hint && <span className="muted small">{hint}</span>}
    </div>
  );
}

/** Simple horizontal bar chart — no chart library needed for counts. */
function BarChart({ title, data, order }) {
  const entries = (order ?? Object.keys(data)).map((k) => [k, data[k] ?? 0]);
  const max = Math.max(1, ...entries.map(([, v]) => v));
  return (
    <div className="card">
      <h2>{title}</h2>
      <ul className="bars" aria-label={title}>
        {entries.map(([label, value]) => (
          <li key={label}>
            <span className="bar-label">{label}</span>
            <span className="bar-track">
              <span className="bar-fill" style={{ width: `${(value / max) * 100}%` }} />
            </span>
            <span className="bar-value">{value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Download links for the CSV exports. Plain links (not fetch): the browser
 * sends the session cookie and saves the file the server names.
 */
export function ExportCard() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const backwards = from && to && from > to;
  const range = { from, to };

  return (
    <div className="card export-card">
      <h2>Export data</h2>
      <p className="muted small">
        CSV files for Power BI or Excel. One row per ticket with its SLA results, and one row per audit event;
        they join on <code>ticket_id</code>. No email addresses, descriptions or comment text are included.
      </p>
      <div className="filters">
        <label>
          Raised from
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Raised to
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {backwards ? (
        <p role="alert" className="error">"Raised from" must be on or before "Raised to".</p>
      ) : (
        <div className="button-row">
          <a className="button primary" href={exportUrl("tickets", range)} download>Tickets (CSV)</a>
          <a className="button" href={exportUrl("ticket-events", range)} download>Ticket events (CSV)</a>
        </div>
      )}
      <p className="muted small">
        {from || to ? "Tickets raised in the chosen dates (desk time, Halifax)." : "All tickets."} Times in the
        files are UTC; <code>created_date_local</code> is the desk's local date.
      </p>
    </div>
  );
}

/** How much the knowledge base is used: resolved tickets with an article, and the most-used articles. */
export function KnowledgeReport({ knowledge }) {
  return (
    <div className="card" data-testid="knowledge-report">
      <h2>Knowledge base</h2>
      <div className="stats">
        <Stat label="Current articles" value={knowledge.articles} />
        <Stat
          label="Resolved with an article"
          value={knowledge.linkedResolutionPercent == null ? null : `${knowledge.linkedResolutionPercent}%`}
          hint={`${knowledge.resolvedWithArticle} resolved ticket${knowledge.resolvedWithArticle === 1 ? "" : "s"} had an article linked`}
        />
      </div>
      {knowledge.topArticles.length > 0 ? (
        <>
          <h3>Most used</h3>
          <ol className="kb-top">
            {knowledge.topArticles.map((a) => (
              <li key={a.id}>
                <a href={`#/kb/${a.id}`}>{a.title}</a>{" "}
                <span className="muted small">· {a.links} ticket{a.links === 1 ? "" : "s"}</span>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="muted small">No articles have been linked to tickets yet.</p>
      )}
    </div>
  );
}

export function ReportsPage() {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api.summary().then(setSummary).catch((err) => setError(err.message));
  }, []);

  if (error) return <p role="alert" className="error">{error}</p>;
  if (!summary) return <p className="muted">Loading…</p>;

  return (
    <section>
      <header className="page-header">
        <h1>Service desk report</h1>
        <p className="muted">Calculated live with SQL from the ticket and audit tables.</p>
      </header>

      <div className="stats">
        <Stat label="Total tickets" value={summary.total} />
        <Stat label="Open" value={summary.open} hint={`${summary.onHold ?? 0} on hold (SLA paused)`} />
        <Stat label="SLA breaches" value={summary.breached} hint="resolved late or overdue" />
        <Stat
          label="SLA compliance"
          value={summary.slaCompliancePercent == null ? null : `${summary.slaCompliancePercent}%`}
          hint="of resolved tickets"
        />
        <Stat
          label="Avg. resolution"
          value={summary.avgResolutionHours == null ? null : `${summary.avgResolutionHours} h`}
        />
      </div>

      <div className="detail-grid">
        <BarChart title="By priority" data={summary.byPriority} order={["P1", "P2", "P3", "P4"]} />
        <BarChart
          title="By status"
          data={summary.byStatus}
          order={["New", "Assigned", "In Progress", "On Hold", "Resolved", "Closed"]}
        />
        <BarChart title="By category" data={summary.byCategory} />
      </div>

      {summary.knowledge && <KnowledgeReport knowledge={summary.knowledge} />}

      <ExportCard />
    </section>
  );
}
