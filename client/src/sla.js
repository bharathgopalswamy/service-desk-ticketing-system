import { isWorkingTime, nextWorkingTime, ROUND_THE_CLOCK, slaTimeBetween } from "../../shared/slaCalendar.js";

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
 * state: "met" | "breached" | "paused" | "at-risk" (under 25% of the target or < 1h left) | "on-track"
 *
 * `calendar` is the ticket's SLA calendar (24×7 or business hours). Time
 * *left* is counted in SLA time: on business hours, "6h left" at 16:00 on
 * a Friday means six working hours, so the deadline is Monday afternoon.
 * Lateness ("breached 2h ago", "resolved 1h late") is plain clock time
 * since the deadline, so it matches the timestamps shown on the ticket.
 *
 * While a ticket is On Hold its clock is stopped: time left is measured
 * from the moment the hold started, and the countdown doesn't move.
 * Outside business hours the label says so, and `resumesAt` is when the
 * clock starts again.
 */
export function slaStatus(ticket, now = new Date(), calendar = ROUND_THE_CLOCK) {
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
  if (clock > due) {
    return paused
      ? { state: "breached", label: `Breached ${formatDuration(due - clock)} before hold` }
      : { state: "breached", label: `Breached ${formatDuration(due - clock)} ago` };
  }
  const remaining = slaTimeBetween(calendar, clock, due);
  const left = formatSlaDuration(remaining, calendar);
  if (paused) return { state: "paused", label: `Paused · ${left} left` };

  // The SLA window is the target itself (in SLA hours): hold time already
  // added to the deadline doesn't count as extra working time. Older API
  // responses without the target fall back to deadline − created − holds.
  const windowMs = ticket.resolveTargetHours
    ? ticket.resolveTargetHours * HOUR
    : due - created - (ticket.slaPausedMs ?? 0);
  const atRisk = remaining < HOUR || remaining < windowMs * 0.25;
  const state = atRisk ? "at-risk" : "on-track";

  if (!isWorkingTime(calendar, now)) {
    return {
      state,
      label: `${left} left · outside hours`,
      resumesAt: new Date(nextWorkingTime(calendar, now)).toISOString(),
    };
  }
  return { state, label: `${left} left` };
}

/**
 * Time left on a business-hours clock, in hours only ("66h 0m"), because
 * "2d 18h" would read as calendar days while a working day is only 9 hours.
 */
function formatSlaDuration(ms, calendar) {
  if (calendar.type !== "business" || ms < 24 * HOUR) return formatDuration(ms);
  const totalMinutes = Math.floor(ms / MINUTE);
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
}

export { formatDuration };

export function formatDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

/** "Mon, Dec 7, 08:00": weekday helps when the clock restarts after a weekend. */
export function formatWeekdayDateTime(iso) {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}
