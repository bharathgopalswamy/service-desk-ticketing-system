import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ExportCard } from "../src/pages/ReportsPage.jsx";
import { exportUrl } from "../src/api.js";

describe("exportUrl", () => {
  it("builds the export link with only the dates that are set", () => {
    expect(exportUrl("tickets")).toBe("/api/exports/tickets.csv");
    expect(exportUrl("tickets", { from: "2026-12-01", to: "" })).toBe("/api/exports/tickets.csv?from=2026-12-01");
    expect(exportUrl("ticket-events", { from: "2026-12-01", to: "2026-12-31" }))
      .toBe("/api/exports/ticket-events.csv?from=2026-12-01&to=2026-12-31");
  });
});

describe("ExportCard", () => {
  it("offers both downloads for all tickets by default", () => {
    render(<ExportCard />);
    expect(screen.getByRole("link", { name: "Tickets (CSV)" })).toHaveAttribute("href", "/api/exports/tickets.csv");
    expect(screen.getByRole("link", { name: "Ticket events (CSV)" })).toHaveAttribute("href", "/api/exports/ticket-events.csv");
    expect(screen.getByText(/All tickets\./)).toBeInTheDocument();
  });

  it("adds the chosen dates to both links", () => {
    render(<ExportCard />);
    fireEvent.change(screen.getByLabelText("Raised from"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("Raised to"), { target: { value: "2026-12-11" } });
    expect(screen.getByRole("link", { name: "Tickets (CSV)" }))
      .toHaveAttribute("href", "/api/exports/tickets.csv?from=2026-12-01&to=2026-12-11");
    expect(screen.getByRole("link", { name: "Ticket events (CSV)" }))
      .toHaveAttribute("href", "/api/exports/ticket-events.csv?from=2026-12-01&to=2026-12-11");
  });

  it("hides the links and explains when the range is backwards", () => {
    render(<ExportCard />);
    fireEvent.change(screen.getByLabelText("Raised from"), { target: { value: "2026-12-11" } });
    fireEvent.change(screen.getByLabelText("Raised to"), { target: { value: "2026-12-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent('"Raised from" must be on or before "Raised to".');
    expect(screen.queryByRole("link", { name: "Tickets (CSV)" })).toBeNull();
  });
});
