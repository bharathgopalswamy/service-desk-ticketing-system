import { useEffect, useState } from "react";
import { api, isStaff } from "../api.js";
import { PriorityBadge, SlaIndicator, StatusBadge } from "../components/Badges.jsx";
import { formatDateTime, formatDuration, formatWeekdayDateTime } from "../sla.js";
import { useTicketCalendar } from "../slaPolicy.js";
import { describeCalendar, isWorkingTime, nextWorkingTime } from "../../../shared/slaCalendar.js";
import { useNow } from "../useNow.js";
import { ArticleBadges, useDebounced } from "../components/Knowledge.jsx";

// Statuses that need a note: the resolution, or the reason for a hold.
const NOTE_REQUIRED = ["Resolved", "On Hold"];

function describeEvent(e) {
  switch (e.type) {
    case "created": return "Ticket created";
    case "assigned": return `Assigned to ${e.toValue}${e.fromValue ? ` (was ${e.fromValue})` : ""}`;
    case "status_change": return `Status: ${e.fromValue} → ${e.toValue}`;
    case "comment": return e.visibility === "internal" ? "Internal note" : "Reply";
    case "sla_paused": return "SLA clock paused";
    case "sla_resumed": return `SLA clock restarted · resolution now due ${formatDateTime(e.toValue)}`;
    case "article_linked": return `Knowledge article linked: ${e.note}`;
    case "article_unlinked": return `Knowledge article removed: ${e.note}`;
    default: return e.type;
  }
}

const NO_PERMISSIONS = { assign: "none", changeStatus: false, comment: false, noteVisibilities: [], linkArticles: false };

/**
 * Knowledge articles for this ticket. Staff see what is linked, up to three
 * suggestions that match the ticket's words (and why), and can search for
 * another; requesters see the public articles staff linked. A failure here
 * never hides the ticket itself.
 */
function KnowledgeCard({ ticket, staff, version, onChanged }) {
  const [linked, setLinked] = useState(null);
  const [suggested, setSuggested] = useState([]);
  const [q, setQ] = useState("");
  // Search results with the words they were for, so stale results are never shown.
  const [found, setFound] = useState({ query: "", list: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const query = useDebounced(q.trim());
  const canLink = !!ticket.permissions?.linkArticles;

  useEffect(() => {
    let cancelled = false;
    const asList = (list) => (Array.isArray(list) ? list : []);
    api.ticketArticles(ticket.id).then((list) => !cancelled && setLinked(asList(list))).catch(() => !cancelled && setLinked([]));
    if (staff) api.suggestedArticles(ticket.id).then((list) => !cancelled && setSuggested(asList(list))).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ticket.id, staff, version]);

  const searching = canLink && query.length >= 2;
  useEffect(() => {
    if (!searching) return undefined;
    let cancelled = false;
    api.searchArticles({ q: query, limit: 5 })
      .then((list) => !cancelled && setFound({ query, list: list.filter((a) => a.status !== "archived") }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [query, searching]);
  const results = searching && found.query === query ? found.list : [];

  async function act(action) {
    setBusy(true);
    try {
      await action();
      setError("");
      setQ("");
      onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (linked === null) return null;
  if (!staff && linked.length === 0) return null;
  const linkedIds = new Set(linked.map((a) => a.id));
  const resolved = ticket.status === "Resolved" || ticket.status === "Closed";

  const linkButton = (a) => (
    <button type="button" disabled={busy} onClick={() => act(() => api.linkArticle(ticket.id, a.id))}
      aria-label={`Link article: ${a.title}`}>
      Link
    </button>
  );

  return (
    <div className="card kb-card" data-testid="knowledge-card">
      <h2>{staff ? "Knowledge base" : "Articles for this problem"}</h2>
      {error && <p role="alert" className="error">{error}</p>}

      {linked.length > 0 ? (
        <ul className="kb-links" aria-label="Linked articles">
          {linked.map((a) => (
            <li key={a.id}>
              <a href={`#/kb/${a.id}`}>{a.title}</a> <ArticleBadges article={a} />
              {staff && canLink && (
                <button type="button" className="link" disabled={busy} aria-label={`Remove link: ${a.title}`}
                  onClick={() => act(() => api.unlinkArticle(ticket.id, a.id))}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">No article linked yet.</p>
      )}

      {staff && canLink && suggested.length > 0 && (
        <>
          <h3>Suggested</h3>
          <ul className="kb-links" aria-label="Suggested articles">
            {suggested.map((a) => (
              <li key={a.id}>
                <a href={`#/kb/${a.id}`}>{a.title}</a> <ArticleBadges article={a} />
                <span className="muted small"> matched: {a.matched.join(", ")}</span>
                {linkButton(a)}
              </li>
            ))}
          </ul>
        </>
      )}

      {staff && canLink && (
        <>
          <label htmlFor="kb-find">Find another article</label>
          <input id="kb-find" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the knowledge base" />
          {results.length > 0 && (
            <ul className="kb-links" aria-label="Search results">
              {results.map((a) => (
                <li key={a.id}>
                  <a href={`#/kb/${a.id}`}>{a.title}</a> <ArticleBadges article={a} />
                  {linkedIds.has(a.id) ? <span className="muted small"> already linked</span> : linkButton(a)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {staff && resolved && (
        <p className="small kb-write">
          <a href={`#/kb/new?from=${ticket.id}`}>Write an article from this ticket</a>
          <span className="muted"> · starts from its description and resolution note</span>
        </p>
      )}
    </div>
  );
}

const NOTE_KINDS = {
  internal: { label: "Internal note", hint: "Staff only. The requester never sees it.", button: "Add internal note" },
  public: { label: "Reply to requester", hint: "The requester sees this on their ticket.", button: "Send reply to requester" },
};

/** Staff choose between an internal work note and a reply the requester will see. */
function NoteKindPicker({ value, onChange }) {
  return (
    <fieldset className="note-kind">
      <legend>This note is</legend>
      {Object.entries(NOTE_KINDS).map(([kind, { label, hint }]) => (
        <label key={kind} className={`note-kind-option${value === kind ? " selected" : ""}`}>
          <input type="radio" name="note-kind" value={kind} checked={value === kind} onChange={() => onChange(kind)} />
          <span>
            <strong>{label}</strong>
            <span className="muted small">{hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Assign controls: a drop-down for leads, "Assign to me" for agents. */
function AssignControls({ ticket, user, busy, run }) {
  const scope = ticket.permissions?.assign ?? "none";
  const [agents, setAgents] = useState([]);
  const [assignee, setAssignee] = useState("");

  useEffect(() => {
    if (scope !== "any") return undefined;
    let cancelled = false;
    api.agents().then((list) => !cancelled && setAgents(list)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [scope]);

  if (scope === "any") {
    return (
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (assignee) run(() => api.assign(ticket.id, assignee));
        }}
      >
        <label htmlFor="assignee">Assign to</label>
        <select id="assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
          <option value="">Choose an agent…</option>
          {agents.map((a) => (
            <option key={a.username} value={a.username} disabled={a.username === ticket.assignee}>
              {a.displayName} ({a.username}){a.username === ticket.assignee ? " · current" : ""}
            </option>
          ))}
        </select>
        <button type="submit" disabled={busy || !assignee}>Assign</button>
      </form>
    );
  }
  if (scope === "self" && ticket.assignee !== user.username) {
    return (
      <p className="inline-form">
        <button type="button" disabled={busy} onClick={() => run(() => api.assign(ticket.id, user.username))}>
          Assign to me
        </button>
      </p>
    );
  }
  return null;
}

/** Which hours count for this ticket, and whether the clock is running now. */
function SlaHours({ ticket, calendar, now }) {
  if (calendar.type !== "business") {
    return <>24×7{ticket.priority === "P1" ? " (major incident: every hour counts)" : ""}</>;
  }
  const stopped = !ticket.resolvedAt && !ticket.onHoldSince && !isWorkingTime(calendar, now);
  return (
    <>
      {calendar.label}: {describeCalendar(calendar)}
      {stopped && (
        <span className="muted small" data-testid="sla-clock-stopped">
          {" "}· clock stopped, restarts {formatWeekdayDateTime(new Date(nextWorkingTime(calendar, now)).toISOString())}
        </span>
      )}
    </>
  );
}

export function TicketPage({ ticketId, user, onBack }) {
  const [ticket, setTicket] = useState(null);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [noteKind, setNoteKind] = useState(null); // null = this user's default
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0); // bump to reload after an action
  const now = useNow();
  const calendar = useTicketCalendar(ticket);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getTicket(ticketId), api.getHistory(ticketId)])
      .then(([t, h]) => {
        if (cancelled) return;
        setTicket(t);
        setHistory(h);
        setError("");
      })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [ticketId, version]);

  async function run(action) {
    setBusy(true);
    try {
      await action();
      setNote("");
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (error && !ticket) return <p role="alert" className="error">{error}</p>;
  if (!ticket) return <p className="muted">Loading…</p>;

  const staff = isStaff(user);
  const permissions = ticket.permissions ?? NO_PERMISSIONS;
  // Kinds of note this user may add; the first is the default (internal for staff).
  const kinds = permissions.noteVisibilities ?? (permissions.comment ? ["public"] : []);
  const kind = kinds.includes(noteKind) ? noteKind : kinds[0];
  // Notes sent with a status change (resolution, hold reason) are shown to the
  // requester, so text typed as an internal note can't be sent that way.
  const internalTextTyped = kind === "internal" && note.trim() !== "";

  return (
    <section>
      <button type="button" className="link" onClick={onBack}>← Back to {staff ? "queue" : "my tickets"}</button>

      <header className="page-header">
        <h1>
          #{ticket.id} {ticket.title}
        </h1>
        <div className="meta-row">
          <PriorityBadge priority={ticket.priority} />
          <StatusBadge status={ticket.status} />
          <SlaIndicator ticket={ticket} now={now} />
        </div>
      </header>

      {error && <p role="alert" className="error">{error}</p>}

      <div className="detail-grid">
        <div className="card">
          <h2>Details</h2>
          <p>{ticket.description}</p>
          <dl>
            <dt>Requester</dt><dd>{ticket.requesterEmail}</dd>
            <dt>Category</dt><dd>{ticket.category}</dd>
            <dt>Impact / Urgency</dt><dd>{ticket.impact} / {ticket.urgency}</dd>
            <dt>Assignee</dt><dd>{ticket.assignee || "Unassigned"}</dd>
            <dt>Created</dt><dd>{formatDateTime(ticket.createdAt)}</dd>
            <dt>SLA hours</dt><dd><SlaHours ticket={ticket} calendar={calendar} now={now} /></dd>
            <dt>Response due</dt><dd>{formatDateTime(ticket.responseDueAt)}</dd>
            <dt>Resolution due</dt><dd>{formatDateTime(ticket.resolveDueAt)}</dd>
            {ticket.onHoldSince && (
              <><dt>On hold since</dt><dd>{formatDateTime(ticket.onHoldSince)} (SLA clock paused)</dd></>
            )}
            {ticket.slaPausedMs > 0 && (
              <><dt>Time on hold</dt><dd>{formatDuration(ticket.slaPausedMs)} ({calendar.type === "business"
                ? "the business-hours part was added to the deadline"
                : "added to the deadline"})</dd></>
            )}
            <dt>Resolved</dt><dd>{formatDateTime(ticket.resolvedAt)}</dd>
          </dl>
        </div>

        <div className="card">
          <h2>{staff ? "Actions" : "Reply"}</h2>
          {staff && <AssignControls ticket={ticket} user={user} busy={busy} run={run} />}

          {permissions.comment && (
            <>
              {kinds.length > 1 && <NoteKindPicker value={kind} onChange={setNoteKind} />}
              <label htmlFor="note">
                {staff ? "Note (required to resolve or to put on hold)" : "Message to the service desk"}
              </label>
              <textarea
                id="note"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={staff ? "Work note, reply, hold reason or resolution details" : "Add details or answer a question from the agent"}
              />
              {staff && (
                <p className="muted small">
                  A note sent with a status change (resolution, hold reason) is shown to the requester.
                </p>
              )}
            </>
          )}

          <div className="button-row">
            {permissions.comment && (
              <button
                type="button"
                disabled={busy || !note.trim()}
                onClick={() => run(() => api.addComment(ticket.id, note.trim(), kind))}
              >
                {staff ? NOTE_KINDS[kind].button : "Send reply"}
              </button>
            )}
            {/* Only the transitions the workflow allows, and only for someone allowed to make them. */}
            {permissions.changeStatus &&
              ticket.allowedNextStatuses.map((status) => (
                <button
                  key={status}
                  type="button"
                  className="primary"
                  disabled={busy || internalTextTyped || (NOTE_REQUIRED.includes(status) && !note.trim())}
                  title={status === "On Hold" ? "Pauses the resolution SLA clock" : undefined}
                  onClick={() => run(() => api.changeStatus(ticket.id, status, note.trim() || undefined))}
                >
                  Move to {status}
                </button>
              ))}
          </div>
          {permissions.changeStatus && internalTextTyped && ticket.allowedNextStatuses.length > 0 && (
            <p className="muted small" data-testid="internal-status-hint">
              Status changes are off while an internal note is typed, because a status note is shown to the requester.
              Add it as an internal note first, or switch to “Reply to requester”.
            </p>
          )}
          {ticket.allowedNextStatuses.length === 0 ? (
            <p className="muted">Closed tickets cannot be changed.</p>
          ) : staff && !permissions.changeStatus ? (
            <p className="muted small">
              {ticket.assignee
                ? `Only ${ticket.assignee} (the assigned agent) or a team lead can change the status.`
                : "Assign the ticket to yourself to start working on it."}
            </p>
          ) : null}
        </div>
      </div>

      <KnowledgeCard ticket={ticket} staff={staff} version={version} onChanged={() => setVersion((v) => v + 1)} />

      <div className="card">
        <h2>Audit trail</h2>
        <ol className="timeline">
          {history.map((e) => (
            <li key={e.id} className={e.visibility === "internal" ? "internal" : undefined}>
              <span className="muted">{formatDateTime(e.createdAt)} · {e.actor}</span>
              <strong>
                {describeEvent(e)}
                {e.visibility === "internal" && <span className="badge badge-internal">Staff only</span>}
              </strong>
              {e.note && <p>{e.note}</p>}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
