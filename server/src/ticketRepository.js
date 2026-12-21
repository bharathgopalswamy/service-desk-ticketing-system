import {
  DEFAULT_SLA_POLICY, SLA_TARGETS, calculateDueDates, calculatePriority, calendarIdFor, formatDuration,
  resumeSla, slaCalendar,
} from "./domain/sla.js";
import { canTransition, allowedNextStatuses } from "./domain/workflow.js";

export class TicketError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Map database rows (snake_case) to API objects (camelCase).
function toTicket(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    requesterEmail: row.requester_email,
    impact: row.impact,
    urgency: row.urgency,
    priority: row.priority,
    status: row.status,
    assignee: row.assignee,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    firstResponseAt: row.first_response_at,
    resolvedAt: row.resolved_at,
    responseDueAt: row.response_due_at,
    resolveDueAt: row.resolve_due_at,
    onHoldSince: row.on_hold_since,
    slaPausedMs: row.sla_paused_ms,
    // Which hours count for this ticket's SLA ("24x7" or "business"), and the
    // targets in SLA hours, so the dashboard can show time left correctly.
    slaCalendar: row.sla_calendar,
    responseTargetHours: SLA_TARGETS[row.priority]?.responseHours,
    resolveTargetHours: SLA_TARGETS[row.priority]?.resolveHours,
    allowedNextStatuses: allowedNextStatuses(row.status),
  };
}

/**
 * All database access for tickets lives here, so routes stay thin and
 * every query uses parameters (no string-built SQL → no SQL injection).
 */
export function createTicketRepository(db, { now = () => new Date(), slaPolicy = DEFAULT_SLA_POLICY } = {}) {
  const addEvent = db.prepare(`
    INSERT INTO ticket_events (ticket_id, type, from_value, to_value, note, actor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  function getById(id) {
    return toTicket(db.prepare("SELECT * FROM tickets WHERE id = ?").get(id));
  }

  function requireTicket(id) {
    const ticket = getById(id);
    if (!ticket) throw new TicketError("Ticket not found.", 404);
    return ticket;
  }

  function create(input, actor = input.requesterEmail) {
    const createdAt = now().toISOString();
    const priority = calculatePriority(input.impact, input.urgency);
    // The calendar is chosen once, from the priority, and stored with the ticket.
    const calendarId = calendarIdFor(priority, slaPolicy);
    const { responseDueAt, resolveDueAt } = calculateDueDates(priority, createdAt, slaCalendar(calendarId, slaPolicy));

    const result = db
      .prepare(`
        INSERT INTO tickets (title, description, category, requester_email, impact, urgency,
          priority, status, created_at, updated_at, response_due_at, resolve_due_at, sla_calendar)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'New', ?, ?, ?, ?, ?)`)
      .run(
        input.title, input.description, input.category, input.requesterEmail,
        input.impact, input.urgency, priority, createdAt, createdAt, responseDueAt, resolveDueAt, calendarId
      );

    const id = Number(result.lastInsertRowid);
    addEvent.run(id, "created", null, "New", null, actor, createdAt);
    return getById(id);
  }

  function list({ status, priority, assignee, requesterEmail } = {}) {
    const conditions = [];
    const params = [];
    if (status) { conditions.push("status = ?"); params.push(status); }
    if (priority) { conditions.push("priority = ?"); params.push(priority); }
    if (assignee) { conditions.push("assignee = ?"); params.push(assignee); }
    // Requesters only ever see their own tickets.
    if (requesterEmail) { conditions.push("requester_email = ? COLLATE NOCASE"); params.push(requesterEmail); }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    // Highest priority first, then oldest first (first in, first out).
    return db
      .prepare(`SELECT * FROM tickets ${where} ORDER BY priority ASC, created_at ASC`)
      .all(...params)
      .map(toTicket);
  }

  function assign(id, assignee, actor) {
    const ticket = requireTicket(id);
    if (ticket.status === "Closed") throw new TicketError("Closed tickets cannot be reassigned.", 409);

    const timestamp = now().toISOString();
    const nextStatus = ticket.status === "New" ? "Assigned" : ticket.status;

    db.prepare("UPDATE tickets SET assignee = ?, status = ?, updated_at = ? WHERE id = ?")
      .run(assignee, nextStatus, timestamp, id);
    addEvent.run(id, "assigned", ticket.assignee, assignee, null, actor, timestamp);
    if (nextStatus !== ticket.status) {
      addEvent.run(id, "status_change", ticket.status, nextStatus, null, actor, timestamp);
    }
    return getById(id);
  }

  function changeStatus(id, nextStatus, actor, note) {
    const ticket = requireTicket(id);

    if (!canTransition(ticket.status, nextStatus)) {
      throw new TicketError(
        `Cannot move a ticket from "${ticket.status}" to "${nextStatus}". ` +
          `Allowed: ${allowedNextStatuses(ticket.status).join(", ") || "none"}.`,
        409
      );
    }
    if (nextStatus === "Resolved" && !note) {
      throw new TicketError("A resolution note is required to resolve a ticket.");
    }
    // Pausing the SLA clock needs a reason, so a hold can't be used just to
    // stop a ticket breaching. The reason goes into the audit trail.
    if (nextStatus === "On Hold" && !note) {
      throw new TicketError("A reason is required to put a ticket on hold (for example, waiting for the requester).");
    }

    const timestamp = now().toISOString();
    // First move into active work counts as the first response.
    const firstResponseAt =
      ticket.firstResponseAt ?? (nextStatus === "In Progress" ? timestamp : null);
    const resolvedAt =
      nextStatus === "Resolved" ? timestamp
      : nextStatus === "In Progress" ? null   // reopened
      : ticket.resolvedAt;

    // SLA clock: stops when the ticket goes On Hold, restarts when it leaves.
    let { resolveDueAt, slaPausedMs } = ticket;
    let onHoldSince = ticket.onHoldSince;
    let slaEvent = null;
    if (nextStatus === "On Hold") {
      onHoldSince = timestamp;
      slaEvent = ["sla_paused", null, null, "Resolution SLA clock paused while the ticket is On Hold."];
    } else if (ticket.status === "On Hold" && ticket.onHoldSince) {
      const resumed = resumeSla(ticket, timestamp, slaCalendar(ticket.slaCalendar, slaPolicy));
      const moved = resumed.heldSlaMs === resumed.heldMs
        ? "deadline moved later by the same time."
        : `${formatDuration(resumed.heldSlaMs)} of that was in business hours, so the deadline moved later by ${formatDuration(resumed.heldSlaMs)} of business time.`;
      slaEvent = [
        "sla_resumed", ticket.resolveDueAt, resumed.resolveDueAt,
        `Resolution SLA clock restarted after ${formatDuration(resumed.heldMs)} on hold; ${moved}`,
      ];
      ({ resolveDueAt, slaPausedMs } = resumed);
      onHoldSince = null;
    }

    // One transaction: the ticket row and its audit events change together.
    db.exec("BEGIN");
    try {
      db.prepare(`
        UPDATE tickets SET status = ?, updated_at = ?, first_response_at = ?, resolved_at = ?,
          resolve_due_at = ?, on_hold_since = ?, sla_paused_ms = ?
        WHERE id = ?`).run(
        nextStatus, timestamp, firstResponseAt, resolvedAt,
        resolveDueAt, onHoldSince, slaPausedMs, id
      );
      addEvent.run(id, "status_change", ticket.status, nextStatus, note ?? null, actor, timestamp);
      if (slaEvent) addEvent.run(id, slaEvent[0], slaEvent[1], slaEvent[2], slaEvent[3], actor, timestamp);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return getById(id);
  }

  /**
   * Adds a note. `visibility` is "public" (a reply the requester sees) or
   * "internal" (a work note for staff only); who may use which is decided
   * in domain/permissions.js before this is called.
   */
  function addComment(id, note, actor, visibility = "public") {
    requireTicket(id);
    const timestamp = now().toISOString();
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO ticket_events (ticket_id, type, from_value, to_value, note, actor, created_at, visibility)
      VALUES (?, 'comment', NULL, NULL, ?, ?, ?, ?)`).run(id, note, actor, timestamp, visibility);
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(timestamp, id);
    return history(id).find((e) => e.id === Number(lastInsertRowid));
  }

  /**
   * The ticket's timeline, oldest first. With includeInternal: false (a
   * requester asking) internal notes are left out by the query itself, so
   * they never leave the database for someone who may not see them.
   */
  function history(id, { includeInternal = true } = {}) {
    requireTicket(id);
    return db
      .prepare(`SELECT id, type, from_value AS fromValue, to_value AS toValue, note, actor,
                created_at AS createdAt, visibility FROM ticket_events
                WHERE ticket_id = ? ${includeInternal ? "" : "AND visibility = 'public'"} ORDER BY id`)
      .all(id)
      .map((row) => ({ ...row }));
  }

  return { create, getById, requireTicket, list, assign, changeStatus, addComment, history };
}
