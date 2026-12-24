import { SERVICE_DESK_HOURS, zonedParts } from "../../shared/slaCalendar.js";
import { SLA_TARGETS, isResolutionBreached } from "./domain/sla.js";
import { isOpen } from "./domain/workflow.js";

/**
 * CSV exports for Power BI or Excel.
 *
 * Two flat tables that join on `ticket_id`:
 *   tickets        one row per ticket, with every SLA figure already worked out
 *   ticket events  one row per audit-trail event (status changes, assignments…)
 *
 * The SLA columns are calculated with the same functions the API and the
 * dashboard use, so a BI report built on the export shows the same breaches
 * and compliance as the app's own Reports page (the tests check this).
 *
 * Data minimisation: the export leaves out requester email addresses,
 * ticket descriptions and comment text. A report needs counts and times,
 * not personal details; anyone who needs the person can open the ticket by
 * its id in the app, where access is checked.
 */

const HOUR_MS = 3_600_000;

export const TICKET_COLUMNS = [
  "ticket_id", "title", "category", "priority", "impact", "urgency", "status", "is_open", "assignee",
  "sla_calendar", "created_at", "created_date_local", "first_response_at", "resolved_at",
  "response_target_hours", "resolve_target_hours", "response_due_at", "resolve_due_at",
  "response_sla", "resolution_sla", "is_breached", "resolution_hours", "sla_paused_hours",
  "on_hold_since", "reopen_count",
];

export const EVENT_COLUMNS = [
  "event_id", "ticket_id", "event_type", "from_value", "to_value", "actor", "actor_role", "created_at",
  "created_date_local",
];

/* ── CSV writing ───────────────────────────────────────────────────────── */

// A spreadsheet treats a cell starting with one of these as a formula, so a
// ticket titled "=HYPERLINK(...)" could run when someone opens the file
// (CSV / formula injection). Such text gets a leading apostrophe, which
// Excel and Power BI show as plain text.
const FORMULA_START = /^[=+\-@\t\r]/;

/** One CSV cell: text is protected and quoted when needed; null is empty. */
export function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let text = String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  // RFC 4180: quote cells containing a comma, quote or line break; double inner quotes.
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Header row + one line per row, CRLF line endings (RFC 4180). The caller
 * adds a UTF-8 byte-order mark so Excel reads accents (e.g. "Café") correctly.
 */
export function toCsv(columns, rows) {
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

/* ── Rows ──────────────────────────────────────────────────────────────── */

const pad = (n) => String(n).padStart(2, "0");

/** The desk's local calendar date of an instant, e.g. "2026-12-11". */
export function localDate(iso, timeZone) {
  const p = zonedParts(new Date(iso).getTime(), timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

const hoursBetween = (from, to) =>
  Math.round(((new Date(to).getTime() - new Date(from).getTime()) / HOUR_MS) * 100) / 100;

/**
 * Response SLA: Met / Missed once the first response happened; before that,
 * Missed if the deadline has already passed, otherwise Pending.
 */
export function responseSlaStatus(ticket, now) {
  const due = new Date(ticket.responseDueAt).getTime();
  if (ticket.firstResponseAt) return new Date(ticket.firstResponseAt).getTime() <= due ? "Met" : "Missed";
  return now.getTime() > due ? "Missed" : "Pending";
}

/**
 * Resolution SLA: Met / Breached once resolved. While open: Breached if the
 * deadline has passed (on hold, the clock is frozen at the start of the
 * hold), otherwise Paused (on hold) or On track. Uses the same breach rule
 * as the API, the dashboard and the Reports page.
 */
export function resolutionSlaStatus(ticket, now) {
  const breached = isResolutionBreached(ticket, now);
  if (ticket.resolvedAt) return breached ? "Breached" : "Met";
  if (breached) return "Breached";
  return ticket.onHoldSince ? "Paused" : "On track";
}

/** One export row from a ticket row of the database (snake_case columns). */
export function ticketExportRow(row, { now, timeZone, reopenCount = 0 }) {
  const ticket = {
    responseDueAt: row.response_due_at,
    resolveDueAt: row.resolve_due_at,
    firstResponseAt: row.first_response_at,
    resolvedAt: row.resolved_at,
    onHoldSince: row.on_hold_since,
  };
  const resolution = resolutionSlaStatus(ticket, now);
  return {
    ticket_id: row.id,
    title: row.title,
    category: row.category,
    priority: row.priority,
    impact: row.impact,
    urgency: row.urgency,
    status: row.status,
    is_open: isOpen(row.status) ? 1 : 0,
    assignee: row.assignee,
    sla_calendar: row.sla_calendar,
    created_at: row.created_at,
    created_date_local: localDate(row.created_at, timeZone),
    first_response_at: row.first_response_at,
    resolved_at: row.resolved_at,
    response_target_hours: SLA_TARGETS[row.priority]?.responseHours ?? null,
    resolve_target_hours: SLA_TARGETS[row.priority]?.resolveHours ?? null,
    response_due_at: row.response_due_at,
    resolve_due_at: row.resolve_due_at,
    response_sla: responseSlaStatus(ticket, now),
    resolution_sla: resolution,
    is_breached: resolution === "Breached" ? 1 : 0,
    // Wall-clock hours from creation to resolution (same as the Reports page average).
    resolution_hours: row.resolved_at ? hoursBetween(row.created_at, row.resolved_at) : null,
    sla_paused_hours: Math.round((row.sla_paused_ms / HOUR_MS) * 100) / 100,
    on_hold_since: row.on_hold_since,
    reopen_count: reopenCount,
  };
}

/** Staff keep their username; requesters (and unknown actors such as a shared mailbox) don't. */
export function actorColumns(actor, roles) {
  const role = roles.get(String(actor ?? "").toLowerCase());
  return role === "agent" || role === "lead"
    ? { actor, actor_role: role }
    : { actor: null, actor_role: "requester" };
}

/**
 * @param timeZone  the desk's time zone, used for `created_date_local` and
 *                  for the from/to date filter (a ticket raised at 21:00 in
 *                  Halifax belongs to that day, not the next UTC day).
 */
export function createExports(db, { now = () => new Date(), timeZone = SERVICE_DESK_HOURS.timeZone } = {}) {
  /** Ticket rows created between two local dates (inclusive), oldest first. */
  async function ticketRowsInRange({ from, to } = {}) {
    return (await db.all("SELECT * FROM tickets ORDER BY id")).filter((row) => {
      const day = localDate(row.created_at, timeZone);
      return (!from || day >= from) && (!to || day <= to);
    });
  }

  async function tickets(range = {}) {
    const current = now();
    // Reopened = moved from Resolved back to In Progress (from the audit trail).
    const reopens = new Map(
      (await db.all(`
        SELECT ticket_id AS id, COUNT(*) AS n FROM ticket_events
        WHERE type = 'status_change' AND from_value = 'Resolved' AND to_value = 'In Progress'
        GROUP BY ticket_id`)).map((r) => [r.id, r.n])
    );
    return (await ticketRowsInRange(range)).map((row) =>
      ticketExportRow(row, { now: current, timeZone, reopenCount: reopens.get(row.id) ?? 0 })
    );
  }

  /**
   * Events of the tickets in the range (not events that happened in the
   * range), so every event row has its ticket row in the tickets export and
   * the relationship in Power BI never has orphans. Notes are left out.
   *
   * Staff are named (workload reports need that); anything a requester did
   * is shown with actor_role "requester" and no name.
   */
  async function events(range = {}) {
    const ids = new Set((await ticketRowsInRange(range)).map((row) => row.id));
    const roles = new Map(
      (await db.all("SELECT username, role FROM users")).map((u) => [u.username.toLowerCase(), u.role])
    );
    const rows = await db.all(`
      SELECT id, ticket_id, type, from_value, to_value, actor, created_at
      FROM ticket_events ORDER BY id`);
    return rows
      .filter((e) => ids.has(e.ticket_id))
      .map((e) => ({
        event_id: e.id,
        ticket_id: e.ticket_id,
        event_type: e.type,
        from_value: e.from_value,
        to_value: e.to_value,
        ...actorColumns(e.actor, roles),
        created_at: e.created_at,
        created_date_local: localDate(e.created_at, timeZone),
      }));
  }

  return { tickets, events };
}
