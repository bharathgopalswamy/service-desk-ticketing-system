const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function formatDuration(ms) {
  const totalMinutes = Math.floor(Math.abs(ms) / MINUTE);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/**
 * Describes where a ticket stands against its resolution SLA.
 * state: "met" | "breached" | "paused" | "at-risk" (under 25% of the window left or < 1h) | "on-track"
 *
 * While a ticket is On Hold its clock is stopped: time left is measured
 * from the moment the hold started, and the countdown doesn't move.
 */
export function slaStatus(ticket, now = new Date()) {
  const due = new Date(ticket.resolveDueAt).getTime();
  const created = new Date(ticket.createdAt).getTime();

  if (ticket.resolvedAt) {
    const resolved = new Date(ticket.resolvedAt).getTime();
    return resolved <= due
      ? { state: "met", label: "SLA met" }
      : { state: "breached", label: `Resolved ${formatDuration(resolved - due)} late` };
  }

  const paused = Boolean(ticket.onHoldSince);
  const clock = paused ? new Date(ticket.onHoldSince).getTime() : now.getTime();
  const remaining = due - clock;
  if (remaining < 0) {
    return paused
      ? { state: "breached", label: `Breached ${formatDuration(remaining)} before hold` }
      : { state: "breached", label: `Breached ${formatDuration(remaining)} ago` };
  }
  if (paused) return { state: "paused", label: `Paused · ${formatDuration(remaining)} left` };

  // The SLA window is the target itself: hold time already added to the
  // deadline doesn't count as extra working time.
  const windowMs = due - created - (ticket.slaPausedMs ?? 0);
  const atRisk = remaining < HOUR || remaining < windowMs * 0.25;
  return { state: atRisk ? "at-risk" : "on-track", label: `${formatDuration(remaining)} left` };
}

export { formatDuration };

export function formatDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}
