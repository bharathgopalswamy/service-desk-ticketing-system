/**
 * Priority and SLA rules, modelled on the ITIL impact × urgency matrix.
 *
 * Impact  = how many people or how much of the business is affected.
 * Urgency = how quickly the business needs it fixed.
 * Priority is derived from both, so agents don't pick it by feel.
 */

export const IMPACTS = ["High", "Medium", "Low"];
export const URGENCIES = ["High", "Medium", "Low"];
export const PRIORITIES = ["P1", "P2", "P3", "P4"];

// Rows = impact, columns = urgency.
const PRIORITY_MATRIX = {
  High: { High: "P1", Medium: "P2", Low: "P3" },
  Medium: { High: "P2", Medium: "P3", Low: "P4" },
  Low: { High: "P3", Medium: "P4", Low: "P4" },
};

// Targets in hours: time to first response and time to resolution.
export const SLA_TARGETS = {
  P1: { responseHours: 0.5, resolveHours: 4 },
  P2: { responseHours: 2, resolveHours: 8 },
  P3: { responseHours: 8, resolveHours: 24 },
  P4: { responseHours: 24, resolveHours: 72 },
};

const HOUR_MS = 60 * 60 * 1000;

export function calculatePriority(impact, urgency) {
  const priority = PRIORITY_MATRIX[impact]?.[urgency];
  if (!priority) {
    throw new Error(`Unknown impact/urgency combination: ${impact}/${urgency}`);
  }
  return priority;
}

/** Returns ISO timestamps for the response and resolution deadlines. */
export function calculateDueDates(priority, createdAt) {
  const target = SLA_TARGETS[priority];
  if (!target) throw new Error(`Unknown priority: ${priority}`);

  const start = new Date(createdAt).getTime();
  return {
    responseDueAt: new Date(start + target.responseHours * HOUR_MS).toISOString(),
    resolveDueAt: new Date(start + target.resolveHours * HOUR_MS).toISOString(),
  };
}

/**
 * A ticket breaches its resolution SLA if it was resolved after the due
 * time, or is still open and the due time has passed. While a ticket is
 * On Hold the clock is frozen at the moment the hold started.
 */
export function isResolutionBreached(ticket, now = new Date()) {
  const due = new Date(ticket.resolveDueAt).getTime();
  const finishedAt = ticket.resolvedAt ? new Date(ticket.resolvedAt).getTime() : null;

  if (finishedAt !== null) return finishedAt > due;
  return slaClockTime(ticket, now).getTime() > due;
}

/*
 * ── Pausing the SLA clock while a ticket is On Hold ──────────────────────
 *
 * When a ticket waits on someone outside the service desk (the requester,
 * a vendor, another team), the resolution clock stops. We store:
 *   on_hold_since  – when the current hold started (null if not on hold)
 *   sla_paused_ms  – total time of finished holds
 * and when a hold ends, the resolution deadline moves later by exactly the
 * time spent on hold. So `resolve_due_at` is always the *effective*
 * deadline, and reports can keep comparing against one column.
 *
 * The response SLA is not affected: a ticket can only go On Hold from
 * In Progress, which already counts as the first response.
 */

/** Where the clock is "now" for SLA purposes: frozen at the start of a hold. */
export function slaClockTime(ticket, now = new Date()) {
  return ticket.onHoldSince ? new Date(ticket.onHoldSince) : now;
}

/**
 * Ends a hold. Returns the new resolution deadline and the updated paused
 * total. A ticket that had already breached before the hold stays breached,
 * because its deadline moves by the hold time only.
 */
export function resumeSla({ resolveDueAt, onHoldSince, slaPausedMs = 0 }, resumedAt) {
  if (!onHoldSince) throw new Error("Ticket is not on hold.");
  const heldMs = Math.max(0, new Date(resumedAt).getTime() - new Date(onHoldSince).getTime());
  return {
    heldMs,
    slaPausedMs: slaPausedMs + heldMs,
    resolveDueAt: new Date(new Date(resolveDueAt).getTime() + heldMs).toISOString(),
  };
}

/**
 * Rebuilds hold time from a ticket's audit trail (status_change events in
 * order). Used to upgrade databases created before pausing existed.
 * Returns the time of finished holds and the start of a hold still open.
 */
export function holdTimeFromHistory(events) {
  let pausedMs = 0;
  let onHoldSince = null;
  for (const e of events) {
    if (e.type !== "status_change") continue;
    if (e.toValue === "On Hold" && !onHoldSince) {
      onHoldSince = e.createdAt;
    } else if (e.fromValue === "On Hold" && onHoldSince) {
      pausedMs += Math.max(0, new Date(e.createdAt).getTime() - new Date(onHoldSince).getTime());
      onHoldSince = null;
    }
  }
  return { pausedMs, onHoldSince };
}

/** Human-readable duration, e.g. "3h 20m" or "2d 4h". */
export function formatDuration(ms) {
  const totalMinutes = Math.floor(Math.abs(ms) / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
