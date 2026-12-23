import { describe, expect, it } from "vitest";
import { seed } from "../src/seed.js";
import { createReports } from "../src/reports.js";
import { openTestDatabase } from "./helpers.js";

describe("demo seed", () => {
  it("creates consistent tickets that follow the workflow rules", async () => {
    const db = await openTestDatabase();
    const now = new Date("2026-11-26T12:00:00Z");
    const count = await seed(db, { now });

    const summary = await createReports(db, { now: () => now }).summary();
    expect(summary.total).toBe(count);
    expect(summary.open).toBeGreaterThan(0);
    expect(summary.byStatus.Closed).toBe(1);
    // The "new hire login" ticket waits on another team: its clock is paused,
    // so it is not counted as a breach. The Excel ticket had a 2.5h hold.
    expect(summary.onHold).toBe(1);
    expect(summary.slaPausedHours).toBe(2.5);

    // Every ticket has a "created" event first in its audit trail.
    const firstEvents = (await db.all("SELECT type FROM ticket_events WHERE id IN (SELECT MIN(id) FROM ticket_events GROUP BY ticket_id)"));
    expect(firstEvents.every((e) => e.type === "created")).toBe(true);
  });
});
