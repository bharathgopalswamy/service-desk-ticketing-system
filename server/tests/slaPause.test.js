import { beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "../src/db.js";
import { setup } from "./helpers.js";
import {
  ROUND_THE_CLOCK_POLICY, holdTimeFromHistory, isResolutionBreached, resumeSla, slaClockTime,
} from "../src/domain/sla.js";

const HOUR = 3600_000;

describe("SLA pause rules (domain)", () => {
  const due = "2026-11-26T17:00:00.000Z";

  it("freezes the SLA clock at the start of a hold", () => {
    const held = { onHoldSince: "2026-11-26T12:00:00.000Z" };
    expect(slaClockTime(held, new Date("2026-11-27T09:00:00Z")).toISOString()).toBe("2026-11-26T12:00:00.000Z");
    expect(slaClockTime({}, new Date("2026-11-27T09:00:00Z")).toISOString()).toBe("2026-11-27T09:00:00.000Z");
  });

  it("does not breach a ticket on hold, however long it waits", () => {
    const ticket = { resolveDueAt: due, resolvedAt: null, onHoldSince: "2026-11-26T12:00:00.000Z" };
    expect(isResolutionBreached(ticket, new Date("2026-11-30T12:00:00Z"))).toBe(false);
  });

  it("keeps a ticket breached if it breached before the hold started", () => {
    const ticket = { resolveDueAt: due, resolvedAt: null, onHoldSince: "2026-11-26T18:00:00.000Z" };
    expect(isResolutionBreached(ticket, new Date("2026-11-26T18:30:00Z"))).toBe(true);
  });

  it("moves the deadline later by the time spent on hold", () => {
    const result = resumeSla(
      { resolveDueAt: due, onHoldSince: "2026-11-26T12:00:00.000Z", slaPausedMs: HOUR },
      "2026-11-26T15:20:00.000Z"
    );
    expect(result).toEqual({
      heldMs: 3 * HOUR + 20 * 60_000,
      heldSlaMs: 3 * HOUR + 20 * 60_000, // 24×7: every held hour counts
      slaPausedMs: 4 * HOUR + 20 * 60_000,
      resolveDueAt: "2026-11-26T20:20:00.000Z",
    });
  });

  it("refuses to resume a ticket that is not on hold", () => {
    expect(() => resumeSla({ resolveDueAt: due, onHoldSince: null }, due)).toThrow(/not on hold/);
  });

  it("rebuilds hold time from the audit trail", () => {
    const sc = (fromValue, toValue, createdAt) => ({ type: "status_change", fromValue, toValue, createdAt });
    const events = [
      { type: "created", toValue: "New", createdAt: "2026-11-26T09:00:00.000Z" },
      sc("In Progress", "On Hold", "2026-11-26T10:00:00.000Z"),
      { type: "comment", createdAt: "2026-11-26T10:30:00.000Z" },
      sc("On Hold", "In Progress", "2026-11-26T12:00:00.000Z"),
      sc("In Progress", "On Hold", "2026-11-26T13:00:00.000Z"),
    ];
    expect(holdTimeFromHistory(events)).toEqual({ pausedMs: 2 * HOUR, onHoldSince: "2026-11-26T13:00:00.000Z" });
    expect(holdTimeFromHistory(events.slice(0, 1))).toEqual({ pausedMs: 0, onHoldSince: null });
  });
});

describe("SLA pause through the API", () => {
  let clock;
  let as;
  const advanceHours = (h) => { clock = new Date(clock.getTime() + h * HOUR); };
  const status = (id, body) => as.priya.patch(`/api/tickets/${id}/status`).send(body);

  beforeEach(async () => {
    clock = new Date("2026-11-26T09:00:00.000Z");
    // These tests check the pause arithmetic on the 24×7 clock; the same
    // rules on business hours are tested in businessHours.test.js.
    ({ as } = await setup({ now: () => clock, slaPolicy: ROUND_THE_CLOCK_POLICY }));
  });

  // P2 ticket: 8-hour resolution SLA → due 17:00, moved to In Progress at 09:00.
  async function ticketInProgress() {
    const res = await as.lead.post("/api/tickets").send({
      title: "Cannot log in to the student portal",
      description: "Login fails with 'account locked' after a password reset.",
      category: "Access", requesterEmail: "student@example.edu", impact: "Medium", urgency: "High",
    });
    await as.lead.patch(`/api/tickets/${res.body.id}/assignee`).send({ assignee: "priya.n" });
    await status(res.body.id, { status: "In Progress" });
    return res.body.id;
  }

  it("requires a reason to put a ticket on hold", async () => {
    const id = await ticketInProgress();
    const res = await status(id, { status: "On Hold" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/reason is required/);
  });

  it("pauses the clock on hold and moves the deadline when work restarts", async () => {
    const id = await ticketInProgress();
    advanceHours(2); // 11:00, 6h of SLA left
    const held = await status(id, { status: "On Hold", note: "Waiting for the student to confirm their ID." });
    expect(held.body).toMatchObject({ onHoldSince: "2026-11-26T11:00:00.000Z", slaPausedMs: 0 });

    advanceHours(10); // 21:00 — past the original 17:00 deadline, but the clock is stopped
    const during = await as.lead.get("/api/reports/summary");
    expect(during.body).toMatchObject({ open: 1, onHold: 1, breached: 0 });

    const resumed = await status(id, { status: "In Progress" });
    expect(resumed.body).toMatchObject({
      onHoldSince: null,
      slaPausedMs: 10 * HOUR,
      resolveDueAt: "2026-11-27T03:00:00.000Z", // 17:00 + 10h on hold → still 6h left
    });

    const history = await as.lead.get(`/api/tickets/${id}/history`);
    const types = history.body.map((e) => e.type);
    expect(types.slice(-4)).toEqual(["status_change", "sla_paused", "status_change", "sla_resumed"]);
    expect(history.body.at(-1)).toMatchObject({
      fromValue: "2026-11-26T17:00:00.000Z",
      toValue: "2026-11-27T03:00:00.000Z",
      actor: "priya.n",
    });
    expect(history.body.at(-1).note).toMatch(/after 10h 0m on hold/);

    const after = await as.lead.get("/api/reports/summary");
    expect(after.body).toMatchObject({ onHold: 0, breached: 0, slaPausedHours: 10 });
  });

  it("adds up several holds", async () => {
    const id = await ticketInProgress();
    for (const hours of [1, 2.5]) {
      await status(id, { status: "On Hold", note: "Waiting on vendor." });
      advanceHours(hours);
      await status(id, { status: "In Progress" });
    }
    const ticket = await as.lead.get(`/api/tickets/${id}`);
    expect(ticket.body.slaPausedMs).toBe(3.5 * HOUR);
    expect(ticket.body.resolveDueAt).toBe("2026-11-26T20:30:00.000Z");
  });

  it("does not let a hold hide a breach that already happened", async () => {
    const id = await ticketInProgress();
    advanceHours(9); // 18:00 — one hour past due
    await status(id, { status: "On Hold", note: "Waiting for replacement part." });
    advanceHours(5);
    expect((await as.lead.get("/api/reports/summary")).body.breached).toBe(1);

    await status(id, { status: "In Progress" });
    advanceHours(0.5);
    const resolved = await status(id, { status: "Resolved", note: "Part replaced." });
    // Deadline moved by 5h (to 22:00) but the ticket was resolved at 23:30 → still late.
    expect(resolved.body.resolveDueAt).toBe("2026-11-26T22:00:00.000Z");
    const report = await as.lead.get("/api/reports/summary");
    expect(report.body).toMatchObject({ breached: 1, slaCompliancePercent: 0 });
  });

  it("credits hold time when a ticket resumed after a hold is resolved on time", async () => {
    const id = await ticketInProgress();
    advanceHours(1);
    await status(id, { status: "On Hold", note: "Waiting for the requester." });
    advanceHours(24);
    await status(id, { status: "In Progress" });
    advanceHours(2);
    await status(id, { status: "Resolved", note: "Account unlocked." });
    // 27h after creation, but only 3h of SLA time used → on time.
    expect((await as.lead.get("/api/reports/summary")).body).toMatchObject({
      breached: 0, slaCompliancePercent: 100, avgResolutionHours: 27,
    });
  });
});

describe("upgrading a v0.2 database", () => {
  it("adds the pause columns and credits holds found in the audit trail", () => {
    // A database exactly as v0.2 created it (no pause columns).
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL,
        category TEXT NOT NULL, requester_email TEXT NOT NULL, impact TEXT NOT NULL, urgency TEXT NOT NULL,
        priority TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'New', assignee TEXT, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, first_response_at TEXT, resolved_at TEXT, response_due_at TEXT NOT NULL,
        resolve_due_at TEXT NOT NULL);
      CREATE TABLE ticket_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, type TEXT NOT NULL,
        from_value TEXT, to_value TEXT, note TEXT, actor TEXT NOT NULL, created_at TEXT NOT NULL);
      INSERT INTO tickets VALUES
        (1, 'Resumed once, now on hold again', 'd', 'Access', 'a@example.edu', 'Medium', 'High', 'P2', 'On Hold',
         'marcus.l', '2026-11-26T09:00:00.000Z', '2026-11-26T14:00:00.000Z', '2026-11-26T09:30:00.000Z', NULL,
         '2026-11-26T11:00:00.000Z', '2026-11-26T17:00:00.000Z'),
        (2, 'Never on hold', 'd', 'Email', 'b@example.edu', 'Low', 'Low', 'P4', 'New',
         NULL, '2026-11-26T09:00:00.000Z', '2026-11-26T09:00:00.000Z', NULL, NULL,
         '2026-11-27T09:00:00.000Z', '2026-11-29T09:00:00.000Z');
      INSERT INTO ticket_events (ticket_id, type, from_value, to_value, actor, created_at) VALUES
        (1, 'created', NULL, 'New', 'a@example.edu', '2026-11-26T09:00:00.000Z'),
        (1, 'status_change', 'In Progress', 'On Hold', 'marcus.l', '2026-11-26T10:00:00.000Z'),
        (1, 'status_change', 'On Hold', 'In Progress', 'marcus.l', '2026-11-26T11:30:00.000Z'),
        (1, 'status_change', 'In Progress', 'On Hold', 'marcus.l', '2026-11-26T14:00:00.000Z'),
        (2, 'created', NULL, 'New', 'b@example.edu', '2026-11-26T09:00:00.000Z');`);

    expect(migrate(db)).toBe(true);
    const rows = db.prepare("SELECT id, on_hold_since, sla_paused_ms, resolve_due_at FROM tickets ORDER BY id").all();
    expect({ ...rows[0] }).toEqual({
      id: 1, on_hold_since: "2026-11-26T14:00:00.000Z", sla_paused_ms: 1.5 * HOUR,
      resolve_due_at: "2026-11-26T18:30:00.000Z",
    });
    expect({ ...rows[1] }).toEqual({
      id: 2, on_hold_since: null, sla_paused_ms: 0, resolve_due_at: "2026-11-29T09:00:00.000Z",
    });

    // Running it again changes nothing.
    expect(migrate(db)).toBe(false);
    expect(db.prepare("SELECT resolve_due_at FROM tickets WHERE id = 1").get().resolve_due_at)
      .toBe("2026-11-26T18:30:00.000Z");
  });
});
