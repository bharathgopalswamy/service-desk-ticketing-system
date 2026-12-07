import { describe, expect, it } from "vitest";
import { slaStatus } from "../src/sla.js";

const base = {
  createdAt: "2026-11-26T08:00:00.000Z",
  resolveDueAt: "2026-11-26T16:00:00.000Z", // 8h window
  resolvedAt: null,
};
const at = (iso) => new Date(iso);

describe("slaStatus", () => {
  it("is on track early in the window", () => {
    expect(slaStatus(base, at("2026-11-26T09:00:00Z"))).toEqual({ state: "on-track", label: "7h 0m left" });
  });

  it("is at risk with under 25% of the window left", () => {
    expect(slaStatus(base, at("2026-11-26T14:30:00Z")).state).toBe("at-risk");
  });

  it("is breached after the due time", () => {
    expect(slaStatus(base, at("2026-11-26T17:15:00Z"))).toEqual({ state: "breached", label: "Breached 1h 15m ago" });
  });

  it("reports met / late for resolved tickets regardless of the current time", () => {
    expect(slaStatus({ ...base, resolvedAt: "2026-11-26T12:00:00Z" }).state).toBe("met");
    expect(slaStatus({ ...base, resolvedAt: "2026-11-26T18:00:00Z" }).label).toBe("Resolved 2h 0m late");
  });

  it("stops counting down while the ticket is on hold", () => {
    const held = { ...base, onHoldSince: "2026-11-26T12:00:00.000Z" };
    // Same answer an hour or a day later: the clock is stopped with 4h left.
    expect(slaStatus(held, at("2026-11-26T13:00:00Z"))).toEqual({ state: "paused", label: "Paused · 4h 0m left" });
    expect(slaStatus(held, at("2026-11-28T13:00:00Z"))).toEqual({ state: "paused", label: "Paused · 4h 0m left" });
  });

  it("shows a breach that happened before the hold", () => {
    const held = { ...base, onHoldSince: "2026-11-26T16:30:00.000Z" };
    expect(slaStatus(held, at("2026-11-27T09:00:00Z"))).toEqual({ state: "breached", label: "Breached 30m before hold" });
  });

  it("measures 'at risk' against the SLA target, not the target plus hold time", () => {
    // 8h target plus 8h already spent on hold → deadline 00:00 next day.
    const resumed = { ...base, resolveDueAt: "2026-11-27T00:00:00.000Z", slaPausedMs: 8 * 3600_000 };
    // 1h 45m left is under 25% of the 8h target (2h) → at risk.
    // 3h 30m left is not. (Treating the window as 16h would wrongly flag it.)
    expect(slaStatus(resumed, at("2026-11-26T22:15:00Z")).state).toBe("at-risk");
    expect(slaStatus(resumed, at("2026-11-26T20:30:00Z")).state).toBe("on-track");
  });
});
