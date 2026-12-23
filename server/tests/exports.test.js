import { beforeEach, describe, expect, it } from "vitest";
import { seed, seedUsers } from "../src/seed.js";
import { createReports } from "../src/reports.js";
import {
  EVENT_COLUMNS, TICKET_COLUMNS, actorColumns, createExports, csvCell, localDate,
  resolutionSlaStatus, responseSlaStatus, toCsv,
} from "../src/exports.js";
import { openTestDatabase, setup } from "./helpers.js";

/** Small RFC 4180 reader for checking our own output (handles quotes and CRLF). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i += 1; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows;
  return { header, records: body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]]))) };
}

describe("CSV writing", () => {
  it("writes empty cells for null and plain numbers", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(12.5)).toBe("12.5");
    expect(csvCell(-3)).toBe("-3"); // a real negative number is not text, so no apostrophe
    expect(csvCell(Number.NaN)).toBe("");
  });

  it("quotes commas, quotes and line breaks (RFC 4180)", () => {
    expect(csvCell("Printer, 2nd floor")).toBe('"Printer, 2nd floor"');
    expect(csvCell('Error "0x80070005"')).toBe('"Error ""0x80070005"""');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell("Café")).toBe("Café");
  });

  it("stops spreadsheet formulas (CSV injection)", () => {
    expect(csvCell("=HYPERLINK(\"http://evil.example\",\"Click\")")).toBe(
      '"\'=HYPERLINK(""http://evil.example"",""Click"")"'
    );
    for (const start of ["+", "-", "@", "\t", "\r"]) expect(csvCell(`${start}SUM(A1)`).replace(/^"/, "")).toMatch(/^'/);
    expect(csvCell("2026-12-11T10:00:00.000Z")).toBe("2026-12-11T10:00:00.000Z");
  });

  it("writes a header and CRLF lines that read back to the same values", () => {
    const rows = [{ a: 1, b: "x, y" }, { a: null, b: 'say "hi"\nbye' }];
    const csv = toCsv(["a", "b"], rows);
    expect(csv.startsWith("a,b\r\n")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(parseCsv(csv).records).toEqual([{ a: "1", b: "x, y" }, { a: "", b: 'say "hi"\nbye' }]);
  });
});

describe("SLA columns", () => {
  const now = new Date("2026-12-11T15:00:00Z");
  const base = { responseDueAt: "2026-12-11T14:00:00Z", resolveDueAt: "2026-12-11T18:00:00Z" };

  it("response SLA: Met, Missed or Pending", () => {
    expect(responseSlaStatus({ ...base, firstResponseAt: "2026-12-11T13:59:00Z" }, now)).toBe("Met");
    expect(responseSlaStatus({ ...base, firstResponseAt: "2026-12-11T14:01:00Z" }, now)).toBe("Missed");
    expect(responseSlaStatus({ ...base, firstResponseAt: null }, now)).toBe("Missed"); // already late
    expect(responseSlaStatus({ ...base, firstResponseAt: null }, new Date("2026-12-11T13:00:00Z"))).toBe("Pending");
  });

  it("resolution SLA: Met, Breached, On track or Paused", () => {
    expect(resolutionSlaStatus({ ...base, resolvedAt: "2026-12-11T17:00:00Z" }, now)).toBe("Met");
    expect(resolutionSlaStatus({ ...base, resolvedAt: "2026-12-11T19:00:00Z" }, now)).toBe("Breached");
    expect(resolutionSlaStatus({ ...base, resolvedAt: null }, now)).toBe("On track");
    expect(resolutionSlaStatus({ ...base, resolvedAt: null }, new Date("2026-12-12T09:00:00Z"))).toBe("Breached");
    // On hold: the clock is frozen at the start of the hold.
    const held = { ...base, resolvedAt: null, onHoldSince: "2026-12-11T16:00:00Z" };
    expect(resolutionSlaStatus(held, new Date("2026-12-14T09:00:00Z"))).toBe("Paused");
    // A hold that started after the deadline can't hide the breach.
    expect(resolutionSlaStatus({ ...held, onHoldSince: "2026-12-11T18:30:00Z" }, now)).toBe("Breached");
  });

  it("uses the desk's local date, not the UTC date", () => {
    // 01:30 UTC on 12 Dec is 21:30 on 11 Dec in Halifax (UTC−4 in winter).
    expect(localDate("2026-12-12T01:30:00Z", "America/Halifax")).toBe("2026-12-11");
    // Summer time (UTC−3).
    expect(localDate("2026-07-01T02:30:00Z", "America/Halifax")).toBe("2026-06-30");
    expect(localDate("2026-07-01T03:30:00Z", "America/Halifax")).toBe("2026-07-01");
  });

  it("names staff but not requesters in events", () => {
    const roles = new Map([["priya.n", "agent"], ["team.lead", "lead"], ["taylor.reid", "requester"]]);
    expect(actorColumns("priya.n", roles)).toEqual({ actor: "priya.n", actor_role: "agent" });
    expect(actorColumns("Team.Lead", roles)).toEqual({ actor: "Team.Lead", actor_role: "lead" });
    expect(actorColumns("taylor.reid", roles)).toEqual({ actor: null, actor_role: "requester" });
    expect(actorColumns("hr.onboarding@example.edu", roles)).toEqual({ actor: null, actor_role: "requester" });
  });
});

// Checked right after seeding and again a week later, when the open demo
// tickets have run past their deadlines (so breaches are non-zero).
describe.each([
  ["at seeding time", 0],
  ["a week later", 7 * 24],
])("export matches the Reports page (demo data, %s)", (label, laterHours) => {
  const seededAt = new Date("2026-12-11T15:00:00Z");
  const now = new Date(seededAt.getTime() + laterHours * 3_600_000);
  let db;
  let rows;
  let summary;

  beforeEach(async () => {
    db = await openTestDatabase();
    await seed(db, { now: seededAt });
    await seedUsers(db, { cost: 1024 });
    rows = await createExports(db, { now: () => now }).tickets();
    summary = await createReports(db, { now: () => now }).summary();
    if (laterHours) expect(summary.breached).toBeGreaterThan(0);
  });

  it("has one row per ticket with every column", () => {
    expect(rows).toHaveLength(summary.total);
    for (const row of rows) expect(Object.keys(row)).toEqual(TICKET_COLUMNS);
  });

  it("gives the same breaches, open, on-hold and paused-hours figures", () => {
    const sum = (key) => rows.reduce((n, r) => n + (r[key] ?? 0), 0);
    expect(sum("is_breached")).toBe(summary.breached);
    expect(sum("is_open")).toBe(summary.open);
    expect(rows.filter((r) => r.on_hold_since).length).toBe(summary.onHold);
    expect(Math.round(sum("sla_paused_hours") * 100) / 100).toBe(summary.slaPausedHours);
  });

  it("gives the same SLA compliance and average resolution time", () => {
    const resolved = rows.filter((r) => r.resolved_at);
    const onTime = resolved.filter((r) => r.resolution_sla === "Met").length;
    expect(Math.round((onTime / resolved.length) * 1000) / 10).toBe(summary.slaCompliancePercent);
    const avg = resolved.reduce((n, r) => n + r.resolution_hours, 0) / resolved.length;
    expect(avg).toBeCloseTo(summary.avgResolutionHours, 1);
  });

  it("gives the same counts by priority and status", () => {
    const countBy = (key) => rows.reduce((m, r) => ({ ...m, [r[key]]: (m[r[key]] ?? 0) + 1 }), {});
    expect(countBy("priority")).toEqual(summary.byPriority);
    expect(countBy("status")).toEqual(summary.byStatus);
  });

  it("exports every audit event without notes or requester names", async () => {
    const events = await createExports(db, { now: () => now }).events();
    const total = (await db.get("SELECT COUNT(*) AS n FROM ticket_events")).n;
    expect(events).toHaveLength(total);
    const ticketIds = new Set(rows.map((r) => r.ticket_id));
    for (const e of events) {
      expect(Object.keys(e)).toEqual(EVENT_COLUMNS);
      expect(ticketIds.has(e.ticket_id)).toBe(true);
    }
    const csv = toCsv(EVENT_COLUMNS, events) + toCsv(TICKET_COLUMNS, rows);
    expect(csv).not.toMatch(/@example\.edu/); // no email addresses anywhere
    expect(csv).not.toContain("Role mapping missing"); // comment text stays in the app
    expect(csv).not.toContain("taylor.reid");
    expect(events.some((e) => e.actor === "priya.n" && e.actor_role === "agent")).toBe(true);
  });
});

describe("export API", () => {
  let clock;
  let as;

  const ticket = {
    title: "Monitor flickers in room 101",
    description: "The second monitor flickers every few seconds.",
    category: "Hardware",
    requesterEmail: "jane@example.com",
    impact: "Low",
    urgency: "Low",
  };

  beforeEach(async () => {
    clock = new Date("2026-12-07T13:00:00Z"); // Monday 09:00 in Halifax
    ({ as } = await setup({ now: () => clock }));
  });

  const get = (who, path) => as[who].get(path).buffer(true).parse((res, cb) => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", (c) => { text += c; });
    res.on("end", () => cb(null, text));
  });

  it("is for staff only", async () => {
    const res = await as.jane.get("/api/exports/tickets.csv");
    expect(res.status).toBe(403);
    expect((await as.jane.get("/api/exports/ticket-events.csv")).status).toBe(403);
    expect((await as.priya.get("/api/exports/tickets.csv")).status).toBe(200);
  });

  it("downloads a UTF-8 CSV file that isn't cached", async () => {
    await as.lead.post("/api/tickets").send(ticket);
    const res = await get("lead", "/api/exports/tickets.csv");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="service-desk-tickets.csv"');
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-row-count"]).toBe("1");
    expect(res.body.charCodeAt(0)).toBe(0xfeff);
    const { header, records } = parseCsv(res.body.slice(1));
    expect(header).toEqual(TICKET_COLUMNS);
    expect(records[0]).toMatchObject({
      ticket_id: "1", priority: "P4", status: "New", is_open: "1", sla_calendar: "business",
      created_date_local: "2026-12-07", response_sla: "Pending", resolution_sla: "On track", reopen_count: "0",
    });
  });

  it("filters by the local date the ticket was raised", async () => {
    await as.lead.post("/api/tickets").send(ticket); // Mon 7 Dec
    clock = new Date("2026-12-09T01:30:00Z"); // Tue 8 Dec, 21:30 in Halifax
    await as.lead.post("/api/tickets").send(ticket);
    clock = new Date("2026-12-10T13:00:00Z"); // Thu 10 Dec
    await as.lead.post("/api/tickets").send(ticket);

    const res = await get("lead", "/api/exports/tickets.csv?from=2026-12-08&to=2026-12-09");
    expect(parseCsv(res.body.slice(1)).records.map((r) => r.ticket_id)).toEqual(["2"]);
    expect(res.headers["content-disposition"]).toContain("service-desk-tickets-2026-12-08-to-2026-12-09.csv");

    const fromOnly = await get("lead", "/api/exports/ticket-events.csv?from=2026-12-10");
    expect(new Set(parseCsv(fromOnly.body.slice(1)).records.map((r) => r.ticket_id))).toEqual(new Set(["3"]));
    expect(fromOnly.headers["content-disposition"]).toContain("ticket-events-2026-12-10-to-latest.csv");
  });

  it("refuses dates that don't exist or a backwards range", async () => {
    for (const query of ["from=2026-02-30", "to=11/12/2026", "from=2026-12-10&to=2026-12-01"]) {
      const res = await as.lead.get(`/api/exports/tickets.csv?${query}`);
      expect(res.status, query).toBe(400);
      expect(res.body.message).toMatch(/^Invalid request/);
    }
  });

  it("counts reopened tickets and records each step as an event", async () => {
    const { body: t } = await as.lead.post("/api/tickets").send(ticket);
    await as.lead.patch(`/api/tickets/${t.id}/assignee`).send({ assignee: "priya.n" });
    await as.priya.patch(`/api/tickets/${t.id}/status`).send({ status: "In Progress" });
    await as.priya.patch(`/api/tickets/${t.id}/status`).send({ status: "Resolved", note: "Replaced the cable." });
    await as.priya.patch(`/api/tickets/${t.id}/status`).send({ status: "In Progress", note: "Still flickers." });
    await as.jane.post(`/api/tickets/${t.id}/comments`).send({ note: "Thanks, it is the left one." });

    const [row] = parseCsv((await get("priya", "/api/exports/tickets.csv")).body.slice(1)).records;
    expect(row).toMatchObject({ reopen_count: "1", resolved_at: "", status: "In Progress", response_sla: "Met" });

    const events = parseCsv((await get("priya", "/api/exports/ticket-events.csv")).body.slice(1)).records;
    expect(events.map((e) => e.event_type)).toEqual([
      "created", "assigned", "status_change", "status_change", "status_change", "status_change", "comment",
    ]);
    // Jane is a requester: her comment is counted but not named, and its text isn't exported.
    expect(events.at(-1)).toMatchObject({ actor: "", actor_role: "requester" });
    expect(JSON.stringify(events)).not.toContain("left one");
  });

  it("protects titles that look like spreadsheet formulas", async () => {
    await as.lead.post("/api/tickets").send({ ...ticket, title: "=HYPERLINK(\"http://x.example\",\"open\")" });
    const res = await get("lead", "/api/exports/tickets.csv");
    expect(parseCsv(res.body.slice(1)).records[0].title).toBe("'=HYPERLINK(\"http://x.example\",\"open\")");
  });
});
