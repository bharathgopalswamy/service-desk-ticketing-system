/**
 * SLA calendars: which hours count towards an SLA target.
 *
 * Shared by the API (to set and move deadlines) and the dashboard (to show
 * how much SLA time is left), so both sides do exactly the same arithmetic.
 * Pure functions, no dependencies: only `Intl` for time zones.
 *
 * Two kinds of calendar:
 *   24×7       every hour counts (major incidents: P1)
 *   business   only opening hours count, e.g. Mon–Fri 08:00–17:00 in the
 *              desk's own time zone, minus holidays
 *
 * Deadlines are always stored as real instants (UTC timestamps). A calendar
 * only decides *which* instant a target such as "8 business hours" lands on.
 * That keeps breach checks and SQL reports simple: they still compare one
 * timestamp with another.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Safety stop for the day-by-day walks below (~10 years).
const MAX_DAYS = 3660;

export const ROUND_THE_CLOCK = Object.freeze({ id: "24x7", label: "24×7", type: "24x7" });

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parseClock(value, field) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value ?? "");
  if (!match) throw new Error(`${field} must be HH:MM (24-hour), got "${value}".`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Builds and checks a business-hours calendar.
 * days: ISO weekday numbers with 0 = Sunday … 6 = Saturday.
 * holidays: local dates ("2026-12-25") on which the desk is closed all day.
 */
export function createBusinessCalendar({ id = "business", label, timeZone, days, open, close, holidays = [] }) {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
  } catch {
    throw new Error(`Unknown time zone "${timeZone}".`);
  }
  const openMin = parseClock(open, "open");
  const closeMin = parseClock(close, "close");
  if (closeMin <= openMin) throw new Error("close must be later than open (overnight shifts are not supported).");
  if (!Array.isArray(days) || days.length === 0 || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    throw new Error("days must list at least one weekday number from 0 (Sunday) to 6 (Saturday).");
  }
  for (const h of holidays) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(h)) throw new Error(`Holiday "${h}" must be a YYYY-MM-DD date.`);
  }
  return Object.freeze({
    id,
    type: "business",
    label: label ?? "Business hours",
    timeZone,
    days: Object.freeze([...new Set(days)].sort()),
    open,
    close,
    holidays: Object.freeze([...holidays].sort()),
  });
}

/*
 * ── Time-zone helpers ─────────────────────────────────────────────────────
 * JavaScript Dates are UTC instants. To find "08:00 on 14 Dec in Halifax"
 * we need the zone's UTC offset on that date, which changes with daylight
 * saving time. Intl.DateTimeFormat knows the rules; we ask it for the local
 * wall-clock parts of an instant and work the offset out from those.
 */
const formatters = new Map();
function partsFormatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat("en-CA", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  return formatters.get(timeZone);
}

/** Local wall-clock parts of an instant in a time zone. */
export function zonedParts(ms, timeZone) {
  const p = Object.fromEntries(partsFormatter(timeZone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second };
}

function offsetMs(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** UTC instant of a local date and time in a time zone (DST-aware). */
export function zonedTimeToUtc(year, month, day, minutesOfDay, timeZone) {
  const wall = Date.UTC(year, month - 1, day) + minutesOfDay * MINUTE_MS;
  // First guess with the offset at the wall time, then correct once in case
  // the offset is different at the real instant (only near a DST change).
  let utc = wall - offsetMs(wall, timeZone);
  utc = wall - offsetMs(utc, timeZone);
  return utc;
}

const pad = (n) => String(n).padStart(2, "0");

/**
 * Opening window of the local day containing `ms` and the following days.
 * Calls visit(openMs, closeMs) for each working day until it returns true.
 * Days on which the desk is closed (weekends, holidays) are skipped.
 */
function walkWorkingDays(cal, ms, visit) {
  const openMin = parseClock(cal.open, "open");
  const closeMin = parseClock(cal.close, "close");
  const start = zonedParts(ms, cal.timeZone);
  // Walk calendar dates with a UTC "date cursor" (no time-zone maths needed).
  let cursor = Date.UTC(start.year, start.month - 1, start.day);
  for (let i = 0; i < MAX_DAYS; i += 1, cursor += DAY_MS) {
    const d = new Date(cursor);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    if (!cal.days.includes(d.getUTCDay())) continue;
    if (cal.holidays.includes(`${y}-${pad(m)}-${pad(day)}`)) continue;
    const openMs = zonedTimeToUtc(y, m, day, openMin, cal.timeZone);
    const closeMs = zonedTimeToUtc(y, m, day, closeMin, cal.timeZone);
    if (visit(openMs, closeMs)) return;
  }
  throw new Error("SLA calendar has no working time in the next ten years.");
}

const toMs = (t) => (typeof t === "number" ? t : new Date(t).getTime());

/** Is the SLA clock running at this instant? */
export function isWorkingTime(cal, at) {
  const ms = toMs(at);
  if (cal.type !== "business") return true;
  let working = false;
  walkWorkingDays(cal, ms, (openMs, closeMs) => {
    working = ms >= openMs && ms < closeMs;
    return true; // only the first working day matters…
  });
  // …unless today is not a working day, in which case the first one found
  // is in the future and `working` is correctly false.
  return working;
}

/** The next instant (at or after `at`) when the SLA clock is running. */
export function nextWorkingTime(cal, at) {
  const ms = toMs(at);
  if (cal.type !== "business") return ms;
  let result = null;
  walkWorkingDays(cal, ms, (openMs, closeMs) => {
    if (ms >= closeMs) return false; // today's hours are over
    result = Math.max(ms, openMs);
    return true;
  });
  return result;
}

/**
 * Adds `durationMs` of SLA time to an instant: the deadline for a target.
 * 24×7: plain addition. Business hours: counts only opening hours, so
 * 8 business hours from Friday 15:00 (08:00–17:00) is Monday 15:00.
 * Adding 0 returns the same instant.
 */
export function addSlaTime(cal, start, durationMs) {
  const ms = toMs(start);
  if (durationMs < 0) throw new Error("durationMs must not be negative.");
  if (cal.type !== "business" || durationMs === 0) return ms + durationMs;

  let left = durationMs;
  let result = null;
  walkWorkingDays(cal, ms, (openMs, closeMs) => {
    const from = Math.max(ms, openMs);
    if (from >= closeMs) return false;
    const available = closeMs - from;
    if (left <= available) {
      result = from + left;
      return true;
    }
    left -= available;
    return false;
  });
  return result;
}

/**
 * SLA time between two instants (0 if `end` is not after `start`).
 * 24×7: plain difference. Business hours: only the overlap with opening hours.
 */
export function slaTimeBetween(cal, start, end) {
  const a = toMs(start);
  const b = toMs(end);
  if (b <= a) return 0;
  if (cal.type !== "business") return b - a;

  let total = 0;
  walkWorkingDays(cal, a, (openMs, closeMs) => {
    if (openMs >= b) return true; // past the end
    total += Math.max(0, Math.min(closeMs, b) - Math.max(openMs, a));
    return false;
  });
  return total;
}

/** "Mon–Fri 08:00–17:00 (America/Halifax), closed on 24 holidays" or "24×7". */
export function describeCalendar(cal) {
  if (cal.type !== "business") return "24×7: every hour counts";
  const days = cal.days;
  const consecutive = days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  const dayText = consecutive && days.length > 2
    ? `${DAY_NAMES[days[0]]}–${DAY_NAMES[days.at(-1)]}`
    : days.map((d) => DAY_NAMES[d]).join(", ");
  const holidayText = cal.holidays.length ? `, closed on ${cal.holidays.length} holidays` : "";
  return `${dayText} ${cal.open}–${cal.close} (${cal.timeZone})${holidayText}`;
}

/**
 * The service desk's opening hours (a fictional college in Nova Scotia).
 * Holidays: public holidays commonly observed in Nova Scotia for 2026–2027,
 * moved to the next weekday when they fall on a weekend. This is demo data:
 * an organisation would replace it with its own closure days.
 */
export const SERVICE_DESK_HOURS = createBusinessCalendar({
  id: "business",
  label: "Business hours",
  timeZone: "America/Halifax",
  days: [1, 2, 3, 4, 5],
  open: "08:00",
  close: "17:00",
  holidays: [
    "2026-01-01", "2026-02-16", "2026-04-03", "2026-05-18", "2026-07-01", "2026-08-03",
    "2026-09-07", "2026-09-30", "2026-10-12", "2026-11-11", "2026-12-25", "2026-12-28",
    "2027-01-01", "2027-02-15", "2027-03-26", "2027-05-24", "2027-07-01", "2027-08-02",
    "2027-09-06", "2027-09-30", "2027-10-11", "2027-11-11", "2027-12-27", "2027-12-28",
  ],
});

/** Looks up a calendar by id in a policy, falling back to 24×7 for "24x7". */
export function calendarById(calendars, id) {
  if (!id || id === ROUND_THE_CLOCK.id) return ROUND_THE_CLOCK;
  const cal = calendars?.[id];
  if (!cal) throw new Error(`Unknown SLA calendar "${id}".`);
  return cal;
}
