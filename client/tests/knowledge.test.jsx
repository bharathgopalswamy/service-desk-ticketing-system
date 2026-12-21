import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { KnowledgePage, resolutionNote } from "../src/pages/KnowledgePage.jsx";
import { TicketPage } from "../src/pages/TicketPage.jsx";
import { NewTicketPage } from "../src/pages/NewTicketPage.jsx";
import { KnowledgeReport } from "../src/pages/ReportsPage.jsx";
import { parseHash } from "../src/App.jsx";

const past = new Date(Date.now() - 2 * 3600_000).toISOString();
const future = new Date(Date.now() + 6 * 3600_000).toISOString();

const priya = { username: "priya.n", displayName: "Priya Nair", email: "priya.n@example.edu", role: "agent" };
const lead = { username: "team.lead", displayName: "Sam Okafor", email: "team.lead@example.edu", role: "lead" };
const taylor = { username: "taylor.reid", displayName: "Taylor Reid", email: "taylor.reid@example.edu", role: "requester" };

const article = (overrides = {}) => ({
  id: 5, title: "Printer jams again and again", category: "Hardware", audience: "public", status: "published",
  symptoms: "Jams every few pages.", resolution: "1. Remove torn paper.\n2. Load a new pack.",
  version: 1, linkCount: 2, createdBy: "jordan.k", updatedBy: "jordan.k", updatedAt: past, sourceTicketId: 7,
  permissions: { edit: true, archive: false }, matched: [], ...overrides,
});

const ticket = (overrides = {}) => ({
  id: 7, title: "Printer jams on every second page", description: "Library printer jams.", category: "Hardware",
  requesterEmail: "library.desk@example.edu", impact: "Medium", urgency: "Medium", priority: "P3",
  status: "In Progress", assignee: "priya.n", createdAt: past, updatedAt: past, firstResponseAt: past,
  resolvedAt: null, responseDueAt: future, resolveDueAt: future, allowedNextStatuses: ["On Hold", "Resolved"],
  permissions: { assign: "self", changeStatus: true, comment: true, noteVisibilities: ["internal", "public"], linkArticles: true },
  ...overrides,
});

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

/** fetch mock answering by "METHOD url" (or by url for GET); everything else is a 404. */
function mockApi(routes) {
  const fetchMock = vi.fn((url, options = {}) => {
    const method = options.method ?? "GET";
    const answer = routes[`${method} ${url}`] ?? (method === "GET" ? routes[url] : undefined);
    if (answer === undefined) return json({ message: "Not found." }, 404);
    return typeof answer === "function" ? answer(url, options) : json(answer);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const calls = (fetchMock, method) =>
  fetchMock.mock.calls.filter(([, o]) => (o?.method ?? "GET") === method).map(([url, o]) => [url, o?.body ? JSON.parse(o.body) : undefined]);

afterEach(() => vi.unstubAllGlobals());

describe("routes", () => {
  it("reads knowledge base pages from the address", () => {
    expect(parseHash("#/kb")).toEqual({ page: "kb", id: null, action: null, fromTicketId: null });
    expect(parseHash("#/kb/5")).toMatchObject({ page: "kb", id: 5, action: null });
    expect(parseHash("#/kb/5/edit")).toMatchObject({ id: 5, action: "edit" });
    expect(parseHash("#/kb/new?from=12")).toMatchObject({ id: null, action: "new", fromTicketId: 12 });
    expect(parseHash("#/kb/new?from=abc").fromTicketId).toBeNull();
    // Existing routes are unchanged.
    expect(parseHash("#/tickets/12")).toMatchObject({ page: "tickets", id: 12 });
    expect(parseHash("")).toMatchObject({ page: "queue", id: null });
  });
});

describe("knowledge base page", () => {
  it("searches as you type and shows why each article matched", async () => {
    const fetchMock = mockApi({
      "/api/kb/articles": [article(), article({ id: 6, title: "Shared drive access", category: "Access", audience: "internal", linkCount: 1 })],
      "/api/kb/articles?q=printer": [article({ matched: ["printer"] })],
    });
    render(<KnowledgePage user={priya} go={() => {}} />);
    const list = await screen.findByRole("list", { name: "Articles" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("Staff only")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New article" })).toHaveAttribute("href", "#/kb/new");

    await userEvent.type(screen.getByRole("searchbox"), "printer");
    expect(await screen.findByText(/matched: printer/)).toBeInTheDocument();
    expect(calls(fetchMock, "GET").map(([url]) => url)).toContain("/api/kb/articles?q=printer");
  });

  it("requesters get no New article button", async () => {
    mockApi({ "/api/kb/articles": [] });
    render(<KnowledgePage user={taylor} go={() => {}} />);
    expect(await screen.findByText(/No articles match/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "New article" })).not.toBeInTheDocument();
  });

  it("shows an article's steps; a team lead can archive it", async () => {
    const fetchMock = mockApi({
      "/api/kb/articles/5": article({ permissions: { edit: true, archive: true } }),
      "PATCH /api/kb/articles/5/status": article({ status: "archived", version: 2, permissions: { edit: true, archive: true } }),
    });
    render(<KnowledgePage user={lead} id={5} go={() => {}} />);
    expect(await screen.findByTestId("article-resolution")).toHaveTextContent("1. Remove torn paper.");
    expect(screen.getByRole("link", { name: "Ticket #7" })).toHaveAttribute("href", "#/tickets/7");

    await userEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(await screen.findByText(/This article is archived/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
    expect(calls(fetchMock, "PATCH")).toEqual([["/api/kb/articles/5/status", { status: "archived" }]]);
  });

  it("an agent can edit but not archive", async () => {
    mockApi({ "/api/kb/articles/5": article() });
    render(<KnowledgePage user={priya} id={5} go={() => {}} />);
    expect(await screen.findByRole("link", { name: "Edit" })).toHaveAttribute("href", "#/kb/5/edit");
    expect(screen.queryByRole("button", { name: "Archive" })).not.toBeInTheDocument();
  });

  it("writing from a ticket starts from its description and resolution note, and sends the source ticket", async () => {
    const go = vi.fn();
    const fetchMock = mockApi({
      "/api/tickets/7": ticket({ status: "Resolved" }),
      "/api/tickets/7/history": [
        { id: 1, type: "status_change", toValue: "Resolved", note: "Replaced the pick-up roller." },
      ],
      "POST /api/kb/articles": () => json(article({ id: 9 }), 201),
    });
    render(<KnowledgePage user={priya} action="new" fromTicketId={7} go={go} />);
    expect(await screen.findByLabelText("Title")).toHaveValue("Printer jams on every second page");
    expect(screen.getByLabelText(/Symptoms/)).toHaveValue("Library printer jams.");
    expect(screen.getByLabelText(/How to fix it/)).toHaveValue("Replaced the pick-up roller.");
    expect(screen.getByRole("radio", { name: /Staff only/ })).toBeChecked();

    await userEvent.click(screen.getByRole("radio", { name: /Everyone/ }));
    await userEvent.click(screen.getByRole("button", { name: "Publish article" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("/kb/9"));
    expect(calls(fetchMock, "POST")[0][1]).toEqual({
      title: "Printer jams on every second page", category: "Hardware", audience: "public",
      symptoms: "Library printer jams.", resolution: "Replaced the pick-up roller.", sourceTicketId: 7,
    });
  });

  it("uses the latest resolution note when a ticket was reopened and resolved again", () => {
    expect(resolutionNote([
      { type: "status_change", toValue: "Resolved", note: "First fix." },
      { type: "status_change", toValue: "In Progress" },
      { type: "comment", note: "Came back." },
      { type: "status_change", toValue: "Resolved", note: "Second fix." },
    ])).toBe("Second fix.");
    expect(resolutionNote([])).toBe("");
  });
});

describe("knowledge on the ticket page", () => {
  const routes = (overrides = {}) => ({
    "/api/tickets/7": ticket(),
    "/api/tickets/7/history": [],
    "/api/tickets/7/articles": [],
    "/api/tickets/7/suggested-articles": [article({ matched: ["printer", "jam"] })],
    "POST /api/tickets/7/articles": () => json(article(), 201),
    ...overrides,
  });

  it("staff see suggestions with the matched words and link one", async () => {
    const fetchMock = mockApi(routes());
    render(<TicketPage ticketId={7} user={priya} onBack={() => {}} />);
    const suggested = await screen.findByRole("list", { name: "Suggested articles" });
    expect(within(suggested).getByText(/matched: printer, jam/)).toBeInTheDocument();

    await userEvent.click(within(suggested).getByRole("button", { name: "Link article: Printer jams again and again" }));
    expect(calls(fetchMock, "POST")).toEqual([["/api/tickets/7/articles", { articleId: 5 }]]);
    // The page reloads the ticket, its timeline and its articles after linking.
    await waitFor(() => expect(calls(fetchMock, "GET").filter(([url]) => url === "/api/tickets/7/articles")).toHaveLength(2));
  });

  it("offers to write an article once the ticket is resolved", async () => {
    mockApi(routes({ "/api/tickets/7": ticket({ status: "Resolved", allowedNextStatuses: ["Closed", "In Progress"] }) }));
    render(<TicketPage ticketId={7} user={priya} onBack={() => {}} />);
    expect(await screen.findByRole("link", { name: "Write an article from this ticket" })).toHaveAttribute("href", "#/kb/new?from=7");
  });

  it("requesters see only the articles staff linked, and nothing when there are none", async () => {
    const requesterTicket = ticket({ permissions: { assign: "none", changeStatus: false, comment: true, noteVisibilities: ["public"], linkArticles: false } });
    mockApi(routes({ "/api/tickets/7": requesterTicket, "/api/tickets/7/articles": [article()] }));
    const { unmount } = render(<TicketPage ticketId={7} user={taylor} onBack={() => {}} />);
    expect(await screen.findByRole("heading", { name: "Articles for this problem" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Printer jams again and again" })).toHaveAttribute("href", "#/kb/5");
    expect(screen.queryByRole("list", { name: "Suggested articles" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Find another article")).not.toBeInTheDocument();
    unmount();

    mockApi(routes({ "/api/tickets/7": requesterTicket }));
    render(<TicketPage ticketId={7} user={taylor} onBack={() => {}} />);
    await screen.findByRole("heading", { name: /Printer jams on every second page/ });
    await waitFor(() => expect(screen.queryByTestId("knowledge-card")).not.toBeInTheDocument());
  });
});

describe("self-service suggestions while raising a ticket", () => {
  it("shows matching articles with their steps once the title is long enough", async () => {
    const fetchMock = mockApi({ "/api/kb/suggestions?title=printer+jams&category=Software": [article()] });
    render(<NewTicketPage user={taylor} onCreated={() => {}} />);
    await userEvent.type(screen.getByLabelText("Title"), "printer jams");
    const box = await screen.findByTestId("kb-suggestions");
    expect(within(box).getByText("Printer jams again and again")).toBeInTheDocument();
    expect(within(box).getByText(/Remove torn paper/)).toBeInTheDocument();
    // Short titles don't search.
    expect(calls(fetchMock, "GET").map(([url]) => url)).toEqual(["/api/kb/suggestions?title=printer+jams&category=Software"]);
  });
});

describe("knowledge report", () => {
  it("shows the share of resolved tickets with an article and the most used articles", () => {
    render(<KnowledgeReport knowledge={{
      articles: 6, resolvedWithArticle: 2, linkedResolutionPercent: 66.7,
      topArticles: [{ id: 2, title: "Excel crashes", audience: "internal", links: 3 }],
    }} />);
    expect(screen.getByText("66.7%")).toBeInTheDocument();
    expect(screen.getByText(/2 resolved tickets had an article linked/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Excel crashes" })).toHaveAttribute("href", "#/kb/2");
  });
});
