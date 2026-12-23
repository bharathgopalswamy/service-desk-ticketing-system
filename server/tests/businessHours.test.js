import { beforeEach, describe, expect, it } from "vitest";
import {
  ROUND_THE_CLOCK, SERVICE_DESK_HOURS, addSlaTime, createBusinessCalendar, describeCalendar,
  isWorkingTime, nextWorkingTime, slaTimeBetween,
} from "../../shared/slaCalendar.js";
import { calculateDueDates, calendarIdFor, isResolutionBreached, resumeSla } from "../src/domain/sla.js";
import { openDatabase, migrate } from "../src/db.js";
import { createTicketRepository } from "../src/ticketRepository.js";
import { setup } from "./helpers.js";

const HOUR = 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const cal = SERVICE_DESK_HOURS; // Mon–Fri 08:00–17:00, America/Halifax

// December 2026: Halifax is on Atlantic Standard Time, UTC−4.
// Thu 3 Dec, Fri 4 Dec, Mon 7 Dec. 25 Dec (Fri) and 28 Dec (Mon) are holidays.

describe("business-hours calendar (shared/slaCalendar.js)", () => {
  it("adds business hours within one day", () => {
    // Thu 09:00 local + 3h → 12:00 local
    expect(iso(addSlaTime(cal, "2026-12-03T13:00:00Z", 3 * HOUR))).toBe("2026-12-03T16:00:00.000Z");
  });

  it("starts the clock at opening time when a ticket arrives early", () => {
    // Thu 05:00 local → clock starts 08:00 → +8h = 16:00 local
    expect(iso(addSlaTime(cal, "2026-12-03T09:00:00Z", 8 * HOUR))).toBe("2026-12-03T20:00:00.000Z");
  });

  it("starts the clock next morning when a ticket arrives after closing", () => {
    // Thu 18:00 local + 1h → Fri 09:00 local
    expect(iso(addSlaTime(cal, "2026-12-03T22:00:00Z", HOUR))).toBe("2026-12-04T13:00:00.000Z");
  });

  it("skips the weekend", () => {
    // Fri 15:00 local + 8h: 2h on Friday, 6h on Monday → Mon 14:00 local
    expect(iso(addSlaTime(cal, "2026-12-04T19:00:00Z", 8 * HOUR))).toBe("2026-12-07T18:00:00.000Z");
  });

  it("skips holidays (Christmas Day, then Boxing Day observed on Monday)", () => {
    // Thu 24 Dec 16:00 local + 2h: 1h on Thursday, then closed Fri 25 → Mon 28 → Tue 29 09:00 local
    expect(iso(addSlaTime(cal, "2026-12-24T20:00:00Z", 2 * HOUR))).toBe("2026-12-29T13:00:00.000Z");
  });

  it("follows daylight saving time (clocks go forward on Sun 14 Mar 2027)", () => {
    // Fri 12 Mar 16:00 AST (UTC−4) + 2h → Mon 15 Mar 09:00 ADT (UTC−3)
    expect(iso(addSlaTime(cal, "2027-03-12T20:00:00Z", 2 * HOUR))).toBe("2027-03-15T12:00:00.000Z");
  });

  it("ends exactly at closing time rather than rolling to the next morning", () => {
    // Thu 08:00 + 9h (a full day) → Thu 17:00 local
    expect(iso(addSlaTime(cal, "2026-12-03T12:00:00Z", 9 * HOUR))).toBe("2026-12-03T21:00:00.000Z");
  });

  it("adding no time returns the same instant, even out of hours", () => {
    expect(iso(addSlaTime(cal, "2026-12-05T15:00:00Z", 0))).toBe("2026-12-05T15:00:00.000Z");
  });

  it("measures only business time between two instants", () => {
    // Fri 16:00 → Mon 09:00 local: 1h on Friday + 1h on Monday
    expect(slaTimeBetween(cal, "2026-12-04T20:00:00Z", "2026-12-07T13:00:00Z")).toBe(2 * HOUR);
    // A whole weekend counts for nothing.
    expect(slaTimeBetween(cal, "2026-12-05T12:00:00Z", "2026-12-06T20:00:00Z")).toBe(0);
    // End before start → 0
    expect(slaTimeBetween(cal, "2026-12-07T13:00:00Z", "2026-12-04T20:00:00Z")).toBe(0);
  });

  it("adding and measuring agree for many starting points and durations", () => {
    // addSlaTime and slaTimeBetween are inverses: measuring from the start to
    // the deadline gives back the target. Deterministic pseudo-random cases.
    let seed = 42;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const base = Date.parse("2026-12-01T00:00:00Z");
    for (let i = 0; i < 200; i += 1) {
      const start = base + Math.floor(random() * 120 * 24) * HOUR / 4;
      const duration = Math.floor(random() * 80 * 4) * HOUR / 4;
      const due = addSlaTime(cal, start, duration);
      expect(slaTimeBetween(cal, start, due)).toBe(duration);
    }
  });

  it("knows when the desk is open and when it next opens", () => {
    expect(isWorkingTime(cal, "2026-12-04T19:00:00Z")).toBe(true); // Fri 15:00
    expect(isWorkingTime(cal, "2026-12-04T21:00:00Z")).toBe(false); // Fri 17:00 (closed)
    expect(isWorkingTime(cal, "2026-12-05T15:00:00Z")).toBe(false); // Saturday
    expect(isWorkingTime(cal, "2026-12-25T15:00:00Z")).toBe(false); // Christmas Day
    expect(iso(nextWorkingTime(cal, "2026-12-05T15:00:00Z"))).toBe("2026-12-07T12:00:00.000Z"); // Mon 08:00
    expect(iso(nextWorkingTime(cal, "2026-12-04T19:00:00Z"))).toBe("2026-12-04T19:00:00.000Z"); // already open
  });

  it("treats 24×7 as plain clock arithmetic", () => {
    expect(iso(addSlaTime(ROUND_THE_CLOCK, "2026-12-05T15:00:00Z", 4 * HOUR))).toBe("2026-12-05T19:00:00.000Z");
    expect(slaTimeBetween(ROUND_THE_CLOCK, "2026-12-05T00:00:00Z", "2026-12-06T00:00:00Z")).toBe(24 * HOUR);
    expect(isWorkingTime(ROUND_THE_CLOCK, "2026-12-25T03:00:00Z")).toBe(true);
  });

  it("rejects calendars that can't work", () => {
    const ok = { timeZone: "America/Halifax", days: [1, 2, 3, 4, 5], open: "08:00", close: "17:00" };
    expect(() => createBusinessCalendar({ ...ok, timeZone: "Mars/Olympus" })).toThrow(/time zone/);
    expect(() => createBusinessCalendar({ ...ok, open: "17:00", close: "08:00" })).toThrow(/later than open/);
    expect(() => createBusinessCalendar({ ...ok, open: "8am" })).toThrow(/HH:MM/);
    expect(() => createBusinessCalendar({ ...ok, days: [] })).toThrow(/weekday/);
    expect(() => createBusinessCalendar({ ...ok, holidays: ["25/12/2026"] })).toThrow(/YYYY-MM-DD/);
  });

  it("describes itself for the dashboard", () => {
    expect(describeCalendar(cal)).toBe("Mon–Fri 08:00–17:00 (America/Halifax), closed on 24 holidays");
    expect(describeCalendar(ROUND_THE_CLOCK)).toBe("24×7: every hour counts");
  });
});

describe("SLA rules on business hours (domain)", () => {
  it("puts P1 on the 24×7 clock and P2–P4 on business hours", () => {
    expect(["P1", "P2", "P3", "P4"].map((p) => calendarIdFor(p))).toEqual(["24x7", "business", "business", "business"]);
  });

  it("counts response and resolution targets in business hours", () => {
    // P3 (8h response, 24h resolution) raised Fri 16:30 local.
    // Response: 0.5h Fri + 7.5h Mon → Mon 15:30. Resolution: 0.5 + 9 + 9 + 5.5 → Wed 13:30.
    expect(calculateDueDates("P3", "2026-12-04T20:30:00Z", cal)).toEqual({
      responseDueAt: "2026-12-07T19:30:00.000Z",
      resolveDueAt: "2026-12-09T17:30:00.000Z",
    });
  });

  it("moves the deadline only by the business time spent on hold", () => {
    // On hold Fri 16:00 → Mon 09:00 local: 65h on the wall clock, 2 business hours.
    const result = resumeSla(
      { resolveDueAt: "2026-12-07T14:00:00Z", onHoldSince: "2026-12-04T20:00:00Z", slaPausedMs: 0 },
      "2026-12-07T13:00:00Z",
      cal
    );
    expect(result).toEqual({
      heldMs: 65 * HOUR,
      heldSlaMs: 2 * HOUR,
      slaPausedMs: 65 * HOUR,
      resolveDueAt: "2026-12-07T16:00:00.000Z", // Mon 10:00 → Mon 12:00 local
    });
  });

  it("keeps a ticket breached if it breached before an out-of-hours hold", () => {
    // Due Fri 15:00, put on hold Fri 16:00 (already late), resumed Mon 09:00.
    const resumed = resumeSla(
      { resolveDueAt: "2026-12-04T19:00:00Z", onHoldSince: "2026-12-04T20:00:00Z" },
      "2026-12-07T13:00:00Z",
      cal
    );
    const ticket = { resolveDueAt: resumed.resolveDueAt, resolvedAt: null, onHoldSince: null };
    expect(isResolutionBreached(ticket, new Date("2026-12-07T13:00:00Z"))).toBe(true);
  });
});

describe("business hours through the API", () => {
  let clock;
  let as;
  const ticketBody = (impact, urgency) => ({
    title: "Projector in room 210 shows no signal",
    description: "HDMI input not detected since this morning's update.",
    category: "Hardware", requesterEmail: "faculty@example.edu", impact, urgency,
  });

  beforeEach(async () => {
    clock = new Date("2026-12-04T20:30:00Z"); // Fri 16:30 in Halifax
    ({ as } = await setup({ now: () => clock }));
  });

  it("keeps P1 on the 24×7 clock", async () => {
    const res = await as.lead.post("/api/tickets").send(ticketBody("High", "High"));
    expect(res.body).toMatchObject({ priority: "P1", slaCalendar: "24x7", resolveDueAt: "2026-12-05T00:30:00.000Z" });
  });

  it("does not count the weekend against a P3 raised late on Friday", async () => {
    const res = await as.lead.post("/api/tickets").send(ticketBody("Medium", "Medium"));
    expect(res.body).toMatchObject({
      priority: "P3", slaCalendar: "business",
      responseDueAt: "2026-12-07T19:30:00.000Z", resolveDueAt: "2026-12-09T17:30:00.000Z",
    });

    // Sunday evening: 48 wall-clock hours later, nothing has breached.
    clock = new Date("2026-12-06T22:00:00Z");
    const report = await as.lead.get("/api/reports/summary");
    expect(report.body.breached).toBe(0);

    // Wednesday 14:00 local: past the 24 business hours → breached.
    clock = new Date("2026-12-09T18:00:00Z");
    expect((await as.lead.get("/api/reports/summary")).body.breached).toBe(1);
  });

  it("moves a P2's deadline by the business hours of a weekend hold and says so", async () => {
    clock = new Date("2026-12-04T19:00:00Z"); // Fri 15:00: P2 due Mon 14:00 local
    const { body: created } = await as.lead.post("/api/tickets").send(ticketBody("Medium", "High"));
    expect(created.resolveDueAt).toBe("2026-12-07T18:00:00.000Z");
    await as.lead.patch(`/api/tickets/${created.id}/assignee`).send({ assignee: "priya.n" });
    await as.priya.patch(`/api/tickets/${created.id}/status`).send({ status: "In Progress" });

    clock = new Date("2026-12-04T20:00:00Z"); // Fri 16:00
    await as.priya.patch(`/api/tickets/${created.id}/status`)
      .send({ status: "On Hold", note: "Waiting for the vendor's replacement cable." });
    clock = new Date("2026-12-07T13:00:00Z"); // Mon 09:00
    const { body: resumed } = await as.priya.patch(`/api/tickets/${created.id}/status`).send({ status: "In Progress" });

    // 2 business hours on hold (Fri 16–17, Mon 08–09) → Mon 14:00 becomes Mon 16:00 local.
    expect(resumed.resolveDueAt).toBe("2026-12-07T20:00:00.000Z");
    expect(resumed.slaPausedMs).toBe(65 * HOUR);

    const { body: history } = await as.priya.get(`/api/tickets/${created.id}/history`);
    const event = history.find((e) => e.type === "sla_resumed");
    expect(event.note).toBe(
      "Resolution SLA clock restarted after 2d 17h on hold; 2h 0m of that was in business hours, " +
      "so the deadline moved later by 2h 0m of business time."
    );
  });

  it("publishes the calendars so the dashboard can count down the same way", async () => {
    const { body } = await as.lead.get("/api/meta");
    expect(body.sla.priorityCalendar).toEqual({ P1: "24x7", P2: "business", P3: "business", P4: "business" });
    expect(body.sla.calendars.business).toMatchObject({ timeZone: "America/Halifax", open: "08:00", close: "17:00" });
    expect(body.sla.targets.P2).toEqual({ responseHours: 2, resolveHours: 8 });
  });
});

// SQLite only: PostgreSQL databases start at the current schema (nothing to upgrade).
describe("upgrading a SQLite database from before business hours", () => {
  it("keeps existing tickets on 24×7 so their deadlines don't change", async () => {
    const db = await openDatabase(":memory:");
    const repo = createTicketRepository(db, { now: () => new Date("2026-12-04T20:30:00Z") });
    const old = await repo.create({
      title: "Old ticket from v0.3b", description: "Created before business hours existed.",
      category: "Other", requesterEmail: "a@example.edu", impact: "Medium", urgency: "Medium",
    });
    // Make the database look like v0.3b: no sla_calendar column, 24×7 deadline.
    await db.exec("ALTER TABLE tickets DROP COLUMN sla_calendar");
    await db.run("UPDATE tickets SET resolve_due_at = ? WHERE id = ?", ["2026-12-05T20:30:00.000Z", old.id]);

    expect(migrate(db.raw)).toBe(true);
    expect(await repo.getById(old.id)).toMatchObject({ slaCalendar: "24x7", resolveDueAt: "2026-12-05T20:30:00.000Z" });
    expect(migrate(db.raw)).toBe(false);

    // New tickets use business hours.
    const fresh = await repo.create({
      title: "New ticket after upgrade", description: "Created after the upgrade ran.",
      category: "Other", requesterEmail: "a@example.edu", impact: "Medium", urgency: "Medium",
    });
    expect(fresh.slaCalendar).toBe("business");
    await db.close();
  });
});
