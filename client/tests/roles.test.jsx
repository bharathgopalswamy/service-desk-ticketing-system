import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App.jsx";
import { TicketPage } from "../src/pages/TicketPage.jsx";
import { NewTicketPage } from "../src/pages/NewTicketPage.jsx";

const future = new Date(Date.now() + 6 * 3600_000).toISOString();
const past = new Date(Date.now() - 2 * 3600_000).toISOString();

const USERS = {
  taylor: { username: "taylor.reid", displayName: "Taylor Reid", email: "taylor.reid@example.edu", role: "requester" },
  priya: { username: "priya.n", displayName: "Priya Nair", email: "priya.n@example.edu", role: "agent" },
  lead: { username: "team.lead", displayName: "Sam Okafor", email: "team.lead@example.edu", role: "lead" },
};

function ticket(overrides = {}) {
  return {
    id: 1, title: "VPN not connecting", description: "Cannot connect to VPN from home.",
    category: "Network", requesterEmail: "taylor.reid@example.edu", impact: "Medium", urgency: "High",
    priority: "P2", status: "Assigned", assignee: "marcus.l", createdAt: past, updatedAt: past,
    firstResponseAt: null, resolvedAt: null, responseDueAt: future, resolveDueAt: future,
    allowedNextStatuses: ["In Progress", "New"], ...overrides,
  };
}

function json(body, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

/** Routes fetch calls by URL; anything not listed is a 404. */
function routes(map) {
  return vi.fn((url, options = {}) => {
    const key = `${options.method ?? "GET"} ${url}`;
    const handler = map[key] ?? map[url];
    if (!handler) return json({ message: "Not found." }, 404);
    return typeof handler === "function" ? handler(options) : handler;
  });
}

let fetchMock;
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => vi.unstubAllGlobals());

describe("signing in", () => {
  it("shows the sign-in page with demo accounts and signs in with one click", async () => {
    fetchMock = routes({
      "/api/auth/me": json({ user: null }),
      "/api/auth/demo": json({ password: "demo1234", accounts: [{ username: "taylor.reid", displayName: "Taylor Reid", role: "requester" }] }),
      "POST /api/auth/login": json({ user: USERS.taylor }),
      "/api/tickets": json([ticket()]),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Sign in as Taylor Reid" }));
    expect(await screen.findByRole("heading", { name: "My tickets" })).toBeInTheDocument();

    const login = fetchMock.mock.calls.find(([url]) => url === "/api/auth/login");
    expect(JSON.parse(login[1].body)).toEqual({ username: "taylor.reid", password: "demo1234" });
    // Requesters get no Reports link.
    expect(screen.queryByRole("link", { name: "Reports" })).not.toBeInTheDocument();
    expect(screen.getByText("Taylor Reid")).toBeInTheDocument();
  });

  it("shows the server's message when the password is wrong", async () => {
    vi.stubGlobal("fetch", routes({
      "/api/auth/me": json({ user: null }),
      "/api/auth/demo": json({ accounts: [], password: null }),
      "POST /api/auth/login": json({ message: "Incorrect username or password." }, 401),
    }));
    render(<App />);

    await userEvent.type(await screen.findByLabelText("Username"), "priya.n");
    await userEvent.type(screen.getByLabelText("Password"), "wrong");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect username or password.");
    expect(screen.queryByRole("heading", { name: "Demo accounts" })).not.toBeInTheDocument();
  });

  it("returns to the sign-in page when the session has expired", async () => {
    vi.stubGlobal("fetch", routes({
      "/api/auth/me": json({ user: USERS.priya }),
      "/api/tickets": json({ message: "Please sign in." }, 401),
      "/api/auth/demo": json({ accounts: [], password: null }),
    }));
    render(<App />);
    expect(await screen.findByText("Your session has ended. Please sign in again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("staff see the queue, Reports and an 'Assigned to me' filter", async () => {
    fetchMock = routes({ "/api/auth/me": json({ user: USERS.priya }), "/api/tickets": json([]), "/api/tickets?assignee=priya.n": json([]) });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Ticket queue" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reports" })).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Assigned to me"));
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith("/api/tickets?assignee=priya.n", expect.any(Object)));
  });
});

describe("ticket actions follow the user's permissions", () => {
  function mockTicket(t, agents = []) {
    fetchMock = routes({ "/api/tickets/1": json(t), "/api/tickets/1/history": json([]), "/api/agents": json(agents) });
    vi.stubGlobal("fetch", fetchMock);
  }

  it("a requester can reply but gets no status or assign buttons", async () => {
    mockTicket(ticket({ permissions: { assign: "none", changeStatus: false, comment: true, noteVisibilities: ["public"] } }));
    render(<TicketPage ticketId={1} user={USERS.taylor} onBack={() => {}} />);

    expect(await screen.findByRole("heading", { name: "Reply" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send reply" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^Move to/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Assign/ })).not.toBeInTheDocument();
  });

  it("an agent sees why they can't change another agent's ticket", async () => {
    mockTicket(ticket({ permissions: { assign: "none", changeStatus: false, comment: true, noteVisibilities: ["internal", "public"] } }));
    render(<TicketPage ticketId={1} user={USERS.priya} onBack={() => {}} />);

    expect(await screen.findByText(/Only marcus\.l \(the assigned agent\) or a team lead/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Move to/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add internal note" })).toBeInTheDocument();
  });

  it("an agent can take an unassigned ticket with one click", async () => {
    mockTicket(ticket({ status: "New", assignee: null, allowedNextStatuses: ["Assigned"], permissions: { assign: "self", changeStatus: false, comment: true, noteVisibilities: ["internal", "public"] } }));
    render(<TicketPage ticketId={1} user={USERS.priya} onBack={() => {}} />);

    await userEvent.click(await screen.findByRole("button", { name: "Assign to me" }));
    const call = fetchMock.mock.calls.find(([, opts]) => opts?.method === "PATCH");
    expect(call[0]).toBe("/api/tickets/1/assignee");
    expect(JSON.parse(call[1].body)).toEqual({ assignee: "priya.n" });
  });

  it("a lead picks the assignee from the list of staff", async () => {
    mockTicket(
      ticket({ permissions: { assign: "any", changeStatus: true, comment: true, noteVisibilities: ["internal", "public"] } }),
      [{ username: "marcus.l", displayName: "Marcus Lee", role: "agent" }, { username: "priya.n", displayName: "Priya Nair", role: "agent" }]
    );
    render(<TicketPage ticketId={1} user={USERS.lead} onBack={() => {}} />);

    const select = await screen.findByLabelText("Assign to");
    await screen.findByRole("option", { name: "Priya Nair (priya.n)" });
    expect(screen.getByRole("option", { name: "Marcus Lee (marcus.l) · current" })).toBeDisabled();
    await userEvent.selectOptions(select, "priya.n");
    await userEvent.click(screen.getByRole("button", { name: "Assign" }));

    const call = fetchMock.mock.calls.find(([, opts]) => opts?.method === "PATCH");
    expect(JSON.parse(call[1].body)).toEqual({ assignee: "priya.n" });
    expect(screen.getByRole("button", { name: "Move to In Progress" })).toBeInTheDocument();
  });
});

describe("NewTicketPage for a requester", () => {
  it("doesn't ask for a requester email and doesn't send one", async () => {
    fetchMock = routes({ "POST /api/tickets": json({ id: 9 }, 201) });
    vi.stubGlobal("fetch", fetchMock);
    const onCreated = vi.fn();
    render(<NewTicketPage user={USERS.taylor} onCreated={onCreated} />);

    expect(screen.queryByLabelText("Requester email")).not.toBeInTheDocument();
    expect(screen.getByText("Requester: you (taylor.reid@example.edu)")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Title"), "Projector not working");
    await userEvent.type(screen.getByLabelText("Description"), "Room 204 projector shows no signal.");
    await userEvent.click(screen.getByRole("button", { name: "Create ticket" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(9));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).requesterEmail).toBeUndefined();
  });
});
