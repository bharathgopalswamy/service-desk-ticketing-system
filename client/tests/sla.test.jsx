import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { slaStatus } from "../src/sla.js";
import { SlaIndicator } from "../src/components/Badges.jsx";
import { SlaPolicyContext } from "../src/slaPolicy.js";
import { SERVICE_DESK_HOURS } from "../../shared/slaCalendar.js";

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

describe("slaStatus on business hours (Mon–Fri 08:00–17:00, Halifax)", () => {
  // P2 raised Fri 4 Dec 2026 at 15:00 local (19:00 UTC): 8 business hours → due Mon 14:00 local.
  const p2 = {
    createdAt: "2026-12-04T19:00:00.000Z",
    resolveDueAt: "2026-12-07T18:00:00.000Z",
    resolvedAt: null,
    slaCalendar: "business",
    resolveTargetHours: 8,
  };

  it("counts time left in business hours, not clock hours", () => {
    // Fri 16:00: 1h left today + 6h on Monday. (On the 24×7 clock this would be 70h.)
    expect(slaStatus(p2, at("2026-12-04T20:00:00Z"), SERVICE_DESK_HOURS)).toEqual({ state: "on-track", label: "7h 0m left" });
  });

  it("says when the clock is stopped outside business hours and when it restarts", () => {
    expect(slaStatus(p2, at("2026-12-05T16:00:00Z"), SERVICE_DESK_HOURS)).toEqual({
      state: "on-track",
      label: "6h 0m left · outside hours",
      resumesAt: "2026-12-07T12:00:00.000Z", // Mon 08:00 local
    });
  });

  it("measures 'at risk' in business hours against the target", () => {
    // Mon 12:30 local: 1h 30m left, under 25% of the 8h target.
    expect(slaStatus(p2, at("2026-12-07T16:30:00Z"), SERVICE_DESK_HOURS)).toEqual({ state: "at-risk", label: "1h 30m left" });
  });

  it("keeps the countdown frozen while on hold", () => {
    const held = { ...p2, onHoldSince: "2026-12-04T20:00:00.000Z" }; // held Fri 16:00
    expect(slaStatus(held, at("2026-12-06T20:00:00Z"), SERVICE_DESK_HOURS)).toEqual({ state: "paused", label: "Paused · 7h 0m left" });
  });

  it("reports lateness in clock time since the deadline", () => {
    expect(slaStatus(p2, at("2026-12-07T19:15:00Z"), SERVICE_DESK_HOURS)).toEqual({ state: "breached", label: "Breached 1h 15m ago" });
  });
});

describe("SlaIndicator", () => {
  const policy = { calendars: { business: SERVICE_DESK_HOURS } };
  const ticket = {
    createdAt: "2026-12-04T19:00:00.000Z", resolveDueAt: "2026-12-07T18:00:00.000Z", resolvedAt: null,
    slaCalendar: "business", resolveTargetHours: 8,
  };

  it("uses the ticket's calendar from the published policy", () => {
    render(
      <SlaPolicyContext.Provider value={policy}>
        <SlaIndicator ticket={ticket} now={at("2026-12-05T16:00:00Z")} />
      </SlaPolicyContext.Provider>
    );
    const badge = screen.getByText("6h 0m left · outside hours");
    expect(badge.getAttribute("title")).toMatch(/^Resolution SLA \(business hours\): clock restarts /);
  });

  it("falls back to the 24×7 clock when no policy has loaded", () => {
    render(<SlaIndicator ticket={ticket} now={at("2026-12-05T16:00:00Z")} />);
    // Sat 12:00 local → Mon 14:00 local is 50 clock hours.
    expect(screen.getByText("2d 2h left")).toBeTruthy();
  });
});

describe("business-hours durations", () => {
  it("shows long business-hours countdowns in hours, not calendar days", () => {
    // P4 (72 business hours) raised Mon 7 Dec 08:00 local → due Wed 16 Dec 17:00 local.
    const p4 = {
      createdAt: "2026-12-07T12:00:00.000Z", resolveDueAt: "2026-12-16T21:00:00.000Z", resolvedAt: null,
      slaCalendar: "business", resolveTargetHours: 72,
    };
    expect(slaStatus(p4, at("2026-12-07T12:00:00Z"), SERVICE_DESK_HOURS).label).toBe("72h 0m left");
  });
});
