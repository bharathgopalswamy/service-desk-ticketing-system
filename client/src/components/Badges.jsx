import { formatWeekdayDateTime, slaStatus } from "../sla.js";
import { useTicketCalendar } from "../slaPolicy.js";

export function PriorityBadge({ priority }) {
  return <span className={`badge priority-${priority.toLowerCase()}`}>{priority}</span>;
}

export function StatusBadge({ status }) {
  const key = status.toLowerCase().replace(/\s+/g, "-");
  return <span className={`badge status-${key}`}>{status}</span>;
}

export function SlaIndicator({ ticket, now }) {
  const calendar = useTicketCalendar(ticket);
  const { state, label, resumesAt } = slaStatus(ticket, now, calendar);
  const title =
    state === "paused" ? "Resolution SLA clock paused while On Hold"
    : resumesAt ? `Resolution SLA (${calendar.label.toLowerCase()}): clock restarts ${formatWeekdayDateTime(resumesAt)}`
    : "Resolution SLA";
  return (
    <span className={`sla sla-${state}`} title={title}>
      {label}
    </span>
  );
}
