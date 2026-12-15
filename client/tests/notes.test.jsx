import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TicketPage } from "../src/pages/TicketPage.jsx";

const future = new Date(Date.now() + 6 * 3600_000).toISOString();
const past = new Date(Date.now() - 2 * 3600_000).toISOString();

const priya = { username: "priya.n", displayName: "Priya Nair", email: "priya.n@example.edu", role: "agent" };
const taylor = { username: "taylor.reid", displayName: "Taylor Reid", email: "taylor.reid@example.edu", role: "requester" };

function ticket(permissions) {
  return {
    id: 1, title: "VPN not connecting", description: "Cannot connect to VPN from home.",
    category: "Network", requesterEmail: "taylor.reid@example.edu", impact: "Medium", urgency: "High",
    priority: "P2", status: "In Progress", assignee: "priya.n", createdAt: past, updatedAt: past,
    firstResponseAt: past, resolvedAt: null, responseDueAt: future, resolveDueAt: future,
    allowedNextStatuses: ["On Hold", "Resolved"], permissions,
  };
}

const STAFF = { assign: "self", changeStatus: true, comment: true, noteVisibilities: ["internal", "public"] };
const REQUESTER = { assign: "none", changeStatus: false, comment: true, noteVisibilities: ["public"] };

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

function mock(t, history = []) {
  const fetchMock = vi.fn((url, options = {}) => {
    if (options.method === "POST") return json({ id: 99, type: "comment" }, 201);
    if (url === "/api/tickets/1") return json(t);
    if (url === "/api/tickets/1/history") return json(history);
    return json({ message: "Not found." }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const posted = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === "POST").map(([url, o]) => [url, JSON.parse(o.body)]);

afterEach(() => vi.unstubAllGlobals());

describe("internal notes and replies on the ticket page", () => {
  it("staff notes are internal by default; switching sends a reply the requester sees", async () => {
    const fetchMock = mock(ticket(STAFF));
    render(<TicketPage ticketId={1} user={priya} onBack={() => {}} />);

    expect(await screen.findByRole("radio", { name: /Internal note/ })).toBeChecked();
    await userEvent.type(screen.getByLabelText(/^Note/), "Checked the VPN logs.");
    await userEvent.click(screen.getByRole("button", { name: "Add internal note" }));
    expect(posted(fetchMock)).toEqual([["/api/tickets/1/comments", { note: "Checked the VPN logs.", visibility: "internal" }]]);

    await userEvent.click(await screen.findByRole("radio", { name: /Reply to requester/ }));
    await userEvent.type(screen.getByLabelText(/^Note/), "Please try again now.");
    await userEvent.click(screen.getByRole("button", { name: "Send reply to requester" }));
    expect(posted(fetchMock)[1]).toEqual(["/api/tickets/1/comments", { note: "Please try again now.", visibility: "public" }]);
  });

  it("text typed as an internal note can't be sent with a status change (status notes are public)", async () => {
    mock(ticket(STAFF));
    render(<TicketPage ticketId={1} user={priya} onBack={() => {}} />);

    await userEvent.type(await screen.findByLabelText(/^Note/), "Vendor case 55-120");
    expect(screen.getByRole("button", { name: "Move to Resolved" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move to On Hold" })).toBeDisabled();
    expect(screen.getByTestId("internal-status-hint")).toHaveTextContent(/shown to the requester/);

    await userEvent.click(screen.getByRole("radio", { name: /Reply to requester/ }));
    expect(screen.getByRole("button", { name: "Move to Resolved" })).toBeEnabled();
    expect(screen.queryByTestId("internal-status-hint")).not.toBeInTheDocument();
  });

  it("a requester gets no choice: their message is always a reply", async () => {
    const fetchMock = mock(ticket(REQUESTER));
    render(<TicketPage ticketId={1} user={taylor} onBack={() => {}} />);

    await userEvent.type(await screen.findByLabelText("Message to the service desk"), "Still failing.");
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send reply" }));
    expect(posted(fetchMock)).toEqual([["/api/tickets/1/comments", { note: "Still failing.", visibility: "public" }]]);
  });

  it("the audit trail marks internal notes as staff only", async () => {
    mock(ticket(STAFF), [
      { id: 1, type: "comment", visibility: "internal", note: "Vendor case 55-120", actor: "priya.n", createdAt: past },
      { id: 2, type: "comment", visibility: "public", note: "We are on it.", actor: "priya.n", createdAt: past },
    ]);
    render(<TicketPage ticketId={1} user={priya} onBack={() => {}} />);

    const [internal, reply] = within(await screen.findByRole("list")).getAllByRole("listitem");
    expect(internal).toHaveTextContent("Internal note");
    expect(internal).toHaveTextContent("Staff only");
    expect(internal).toHaveClass("internal");
    expect(reply).toHaveTextContent("Reply");
    expect(reply).not.toHaveTextContent("Staff only");
  });
});
