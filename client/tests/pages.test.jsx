import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueuePage } from "../src/pages/QueuePage.jsx";
import { TicketPage } from "../src/pages/TicketPage.jsx";
import { NewTicketPage } from "../src/pages/NewTicketPage.jsx";

const lead = { username: "team.lead", displayName: "Sam Okafor", email: "lead@example.edu", role: "lead" };
const future = new Date(Date.now() + 6 * 3600_000).toISOString();
const past = new Date(Date.now() - 2 * 3600_000).toISOString();

function ticket(overrides = {}) {
  return {
    id: 1, title: "VPN not connecting", description: "Cannot connect to VPN from home.",
    category: "Network", requesterEmail: "a@example.com", impact: "Medium", urgency: "High",
    priority: "P2", status: "New", assignee: null, createdAt: past, updatedAt: past,
    firstResponseAt: null, resolvedAt: null, responseDueAt: future, resolveDueAt: future,
    allowedNextStatuses: ["Assigned"], permissions: { assign: "any", changeStatus: true, comment: true, noteVisibilities: ["internal", "public"] }, ...overrides,
  };
}

function json(body, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

let fetchMock;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("QueuePage", () => {
  it("lists open tickets with priority, status and SLA", async () => {
    fetchMock.mockReturnValue(json([
      ticket(),
      ticket({ id: 2, title: "Old resolved ticket", status: "Resolved", resolvedAt: past }),
    ]));
    render(<QueuePage user={lead} onOpenTicket={() => {}} />);

    const row = (await screen.findByText("VPN not connecting")).closest("tr");
    expect(within(row).getByText("P2")).toBeInTheDocument();
    expect(within(row).getByText("New")).toBeInTheDocument();
    expect(within(row).getByText(/left$/)).toBeInTheDocument();
    // "Open tickets only" is on by default.
    expect(screen.queryByText("Old resolved ticket")).not.toBeInTheDocument();
  });

  it("sends the selected filter to the API", async () => {
    fetchMock.mockReturnValue(json([]));
    render(<QueuePage user={lead} onOpenTicket={() => {}} />);
    await screen.findByText(/No tickets match/);

    await userEvent.selectOptions(screen.getByLabelText("Priority"), "P1");
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith("/api/tickets?priority=P1", expect.any(Object)));
  });

  it("shows API errors", async () => {
    fetchMock.mockReturnValue(json({ message: "Database unavailable" }, 500));
    render(<QueuePage user={lead} onOpenTicket={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Database unavailable");
  });
});

describe("TicketPage", () => {
  function mockTicket(t) {
    fetchMock.mockImplementation((url) =>
      url === "/api/agents" ? json([]) : url.endsWith("/history")
        ? json([{ id: 1, type: "created", actor: "a@example.com", createdAt: past, fromValue: null, toValue: "New", note: null }])
        : json(t)
    );
  }

  it("offers only the workflow's allowed next statuses", async () => {
    mockTicket(ticket({ status: "In Progress", allowedNextStatuses: ["On Hold", "Resolved"] }));
    render(<TicketPage ticketId={1} user={lead} onBack={() => {}} />);

    // Both need a note first: a resolution, or the reason for the hold.
    expect(await screen.findByRole("button", { name: "Move to On Hold" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move to Resolved" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Move to Closed" })).not.toBeInTheDocument();
    expect(screen.getByText("Ticket created")).toBeInTheDocument();
  });

  it("requires a note before resolving and sends it", async () => {
    mockTicket(ticket({ status: "In Progress", allowedNextStatuses: ["On Hold", "Resolved"] }));
    render(<TicketPage ticketId={1} user={lead} onBack={() => {}} />);

    // Status notes are shown to the requester, so the note is written as a reply.
    await userEvent.click(await screen.findByRole("radio", { name: /Reply to requester/ }));
    await userEvent.type(screen.getByLabelText(/Note/), "Reset VPN profile");
    await userEvent.click(screen.getByRole("button", { name: "Move to Resolved" }));

    const call = fetchMock.mock.calls.find(([, opts]) => opts?.method === "PATCH");
    expect(call[0]).toBe("/api/tickets/1/status");
    expect(JSON.parse(call[1].body)).toEqual({ status: "Resolved", note: "Reset VPN profile" });
  });
});

describe("TicketPage on hold", () => {
  it("needs a reason to put a ticket on hold and sends it", async () => {
    fetchMock.mockImplementation((url) =>
      url === "/api/agents" ? json([]) : url.endsWith("/history") ? json([]) : json(ticket({ status: "In Progress", allowedNextStatuses: ["On Hold", "Resolved"] }))
    );
    render(<TicketPage ticketId={1} user={lead} onBack={() => {}} />);

    await userEvent.click(await screen.findByRole("radio", { name: /Reply to requester/ }));
    await userEvent.type(screen.getByLabelText(/Note/), "Waiting for the user to reboot");
    await userEvent.click(screen.getByRole("button", { name: "Move to On Hold" }));

    const call = fetchMock.mock.calls.find(([, opts]) => opts?.method === "PATCH");
    expect(JSON.parse(call[1].body)).toEqual({ status: "On Hold", note: "Waiting for the user to reboot" });
  });

  it("shows the paused clock, time on hold and SLA events in the audit trail", async () => {
    const holdStart = new Date(Date.now() - 5 * 3600_000).toISOString();
    const due = new Date(Date.parse(holdStart) + 3 * 3600_000).toISOString();
    fetchMock.mockImplementation((url) =>
      url === "/api/agents" ? json([]) : url.endsWith("/history")
        ? json([
            { id: 1, type: "sla_paused", actor: "priya.n", createdAt: past, fromValue: null, toValue: null, note: "Resolution SLA clock paused while the ticket is On Hold." },
            { id: 2, type: "sla_resumed", actor: "priya.n", createdAt: past, fromValue: past, toValue: future, note: null },
          ])
        : json(ticket({
            status: "On Hold", allowedNextStatuses: ["In Progress"],
            onHoldSince: holdStart, resolveDueAt: due, slaPausedMs: 90 * 60_000,
          }))
    );
    render(<TicketPage ticketId={1} user={lead} onBack={() => {}} />);

    // Deadline already passed in wall-clock time, but the clock stopped with 3h left.
    expect(await screen.findByText("Paused · 3h 0m left")).toBeInTheDocument();
    expect(screen.getByText(/SLA clock paused\)/)).toBeInTheDocument();
    expect(screen.getByText("1h 30m (added to the deadline)")).toBeInTheDocument();
    expect(screen.getByText("SLA clock paused")).toBeInTheDocument();
    expect(screen.getByText(/^SLA clock restarted · resolution now due/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move to In Progress" })).toBeEnabled();
  });
});

describe("NewTicketPage", () => {
  it("previews priority from impact × urgency and submits", async () => {
    fetchMock.mockReturnValue(json({ id: 7 }, 201));
    const onCreated = vi.fn();
    render(<NewTicketPage user={lead} onCreated={onCreated} />);

    expect(screen.getByTestId("priority-preview")).toHaveTextContent("P3");
    await userEvent.selectOptions(screen.getByLabelText("Impact"), "High");
    await userEvent.selectOptions(screen.getByLabelText("Urgency"), "High");
    expect(screen.getByTestId("priority-preview")).toHaveTextContent("P1");

    await userEvent.type(screen.getByLabelText("Title"), "Server room outage");
    await userEvent.type(screen.getByLabelText("Description"), "All servers in rack B are offline.");
    await userEvent.type(screen.getByLabelText("Requester email"), "ops@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(7));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ impact: "High", urgency: "High", category: "Software" });
  });
});
