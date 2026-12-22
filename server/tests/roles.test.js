import { beforeEach, describe, expect, it } from "vitest";
import {
  assignDenied, assignScope, canChangeStatus, canViewReports, canViewTicket, ticketPermissions,
} from "../src/domain/permissions.js";
import { setup } from "./helpers.js";

const lead = { username: "team.lead", email: "lead@example.com", role: "lead" };
const priya = { username: "priya.n", email: "priya@example.com", role: "agent" };
const jane = { username: "jane", email: "jane@example.com", role: "requester" };

describe("permission rules (domain)", () => {
  const unassigned = { status: "New", assignee: null, requesterEmail: "Jane@Example.com" };
  const marcusTicket = { status: "In Progress", assignee: "marcus.l", requesterEmail: "omar@example.com" };

  it("requesters see only their own tickets (email compared case-insensitively)", () => {
    expect(canViewTicket(jane, unassigned)).toBe(true);
    expect(canViewTicket(jane, marcusTicket)).toBe(false);
    expect(canViewTicket(priya, marcusTicket)).toBe(true);
    expect(canViewTicket(null, unassigned)).toBe(false);
  });

  it("agents take unassigned tickets; only leads assign others or reassign", () => {
    expect(assignScope(priya, unassigned)).toBe("self");
    expect(assignScope(priya, marcusTicket)).toBe("none");
    expect(assignScope(lead, marcusTicket)).toBe("any");
    expect(assignScope(jane, unassigned)).toBe("none");
    expect(assignScope(lead, { ...marcusTicket, status: "Closed" })).toBe("none");

    expect(assignDenied(priya, unassigned, "priya.n")).toBeNull();
    expect(assignDenied(priya, unassigned, "marcus.l")).toMatch(/only assign tickets to themselves/);
    expect(assignDenied(priya, marcusTicket, "priya.n")).toMatch(/assigned to marcus\.l/);
    expect(assignDenied(lead, marcusTicket, "priya.n")).toBeNull();
    expect(assignDenied(jane, unassigned, "jane")).toMatch(/Only service desk staff/);
  });

  it("only the assigned agent or a lead changes status; reports are for staff", () => {
    expect(canChangeStatus(priya, { ...marcusTicket, assignee: "priya.n" })).toBe(true);
    expect(canChangeStatus(priya, marcusTicket)).toBe(false);
    expect(canChangeStatus(lead, marcusTicket)).toBe(true);
    expect(canChangeStatus(jane, unassigned)).toBe(false);
    expect([jane, priya, lead].map(canViewReports)).toEqual([false, true, true]);
    expect(ticketPermissions(jane, unassigned)).toEqual({ assign: "none", changeStatus: false, comment: true, noteVisibilities: ["public"], linkArticles: false });
  });
});

describe("roles through the API", () => {
  let as;
  const newTicket = {
    title: "Laptop will not connect to Wi-Fi",
    description: "Since this morning my laptop cannot see the office network.",
    category: "Network",
    impact: "Medium",
    urgency: "High",
  };

  beforeEach(async () => {
    ({ as } = await setup());
  });

  it("a requester's ticket is always raised in their own name", async () => {
    const res = await as.jane.post("/api/tickets").send({ ...newTicket, requesterEmail: "someone.else@example.com" });
    expect(res.status).toBe(201);
    expect(res.body.requesterEmail).toBe("jane@example.com");
    expect(res.body.permissions).toEqual({ assign: "none", changeStatus: false, comment: true, noteVisibilities: ["public"], linkArticles: false });
    const history = await as.jane.get(`/api/tickets/${res.body.id}/history`);
    expect(history.body[0]).toMatchObject({ type: "created", actor: "jane" });
  });

  it("staff must say who the requester is when raising a ticket for someone", async () => {
    expect((await as.priya.post("/api/tickets").send(newTicket)).status).toBe(400);
    const res = await as.priya.post("/api/tickets").send({ ...newTicket, requesterEmail: "omar@example.com" });
    expect(res.body).toMatchObject({ requesterEmail: "omar@example.com" });
  });

  it("requesters see only their own tickets; someone else's is a 404", async () => {
    const janes = (await as.jane.post("/api/tickets").send(newTicket)).body;
    const omars = (await as.omar.post("/api/tickets").send({ ...newTicket, title: "Omar's printer is jammed" })).body;

    expect((await as.jane.get("/api/tickets")).body.map((t) => t.id)).toEqual([janes.id]);
    expect((await as.jane.get(`/api/tickets/${omars.id}`)).status).toBe(404);
    expect((await as.jane.get(`/api/tickets/${omars.id}/history`)).status).toBe(404);
    expect((await as.jane.post(`/api/tickets/${omars.id}/comments`).send({ note: "hi" })).status).toBe(404);
    expect((await as.priya.get("/api/tickets")).body).toHaveLength(2);
  });

  it("requesters can reply on their ticket but not assign, change status or see reports", async () => {
    const { id } = (await as.jane.post("/api/tickets").send(newTicket)).body;
    const reply = await as.jane.post(`/api/tickets/${id}/comments`).send({ note: "It is the 3rd floor laptop." });
    expect(reply.status).toBe(201);
    expect(reply.body.actor).toBe("jane");

    expect((await as.jane.patch(`/api/tickets/${id}/assignee`).send({ assignee: "priya.n" })).status).toBe(403);
    expect((await as.jane.patch(`/api/tickets/${id}/status`).send({ status: "Assigned" })).status).toBe(403);
    expect((await as.jane.get("/api/reports/summary")).status).toBe(403);
    expect((await as.jane.get("/api/agents")).status).toBe(403);
  });

  it("an agent can take an unassigned ticket, but not give it to someone else", async () => {
    const { id } = (await as.jane.post("/api/tickets").send(newTicket)).body;

    const other = await as.priya.patch(`/api/tickets/${id}/assignee`).send({ assignee: "marcus.l" });
    expect(other.status).toBe(403);
    expect(other.body.message).toMatch(/only assign tickets to themselves/);

    const taken = await as.priya.patch(`/api/tickets/${id}/assignee`).send({ assignee: "priya.n" });
    expect(taken.body).toMatchObject({ assignee: "priya.n", status: "Assigned", permissions: { assign: "self", changeStatus: true } });

    // Marcus can see it but can't take it over or work it.
    const view = await as.marcus.get(`/api/tickets/${id}`);
    expect(view.body.permissions).toEqual({ assign: "none", changeStatus: false, comment: true, noteVisibilities: ["internal", "public"], linkArticles: true });
    expect((await as.marcus.patch(`/api/tickets/${id}/assignee`).send({ assignee: "marcus.l" })).status).toBe(403);
    const status = await as.marcus.patch(`/api/tickets/${id}/status`).send({ status: "In Progress" });
    expect(status.status).toBe(403);
    expect(status.body.message).toMatch(/Only priya\.n \(the assigned agent\) or a team lead/);
  });

  it("a lead can reassign and work any ticket, and the audit trail names them", async () => {
    const { id } = (await as.jane.post("/api/tickets").send(newTicket)).body;
    await as.priya.patch(`/api/tickets/${id}/assignee`).send({ assignee: "priya.n" });

    const moved = await as.lead.patch(`/api/tickets/${id}/assignee`).send({ assignee: "marcus.l" });
    expect(moved.body.assignee).toBe("marcus.l");
    expect((await as.lead.patch(`/api/tickets/${id}/status`).send({ status: "In Progress" })).status).toBe(200);

    const history = (await as.lead.get(`/api/tickets/${id}/history`)).body;
    expect(history.filter((e) => e.type === "assigned").map((e) => [e.actor, e.fromValue, e.toValue])).toEqual([
      ["priya.n", null, "priya.n"],
      ["team.lead", "priya.n", "marcus.l"],
    ]);
  });

  it("tickets can only be assigned to active staff accounts", async () => {
    const { id } = (await as.jane.post("/api/tickets").send(newTicket)).body;
    const typo = await as.lead.patch(`/api/tickets/${id}/assignee`).send({ assignee: "priya" });
    expect(typo.status).toBe(400);
    expect(typo.body.message).toMatch(/"priya" is not an active agent or team lead/);
    expect((await as.lead.patch(`/api/tickets/${id}/assignee`).send({ assignee: "jane" })).status).toBe(400);
  });

  it("lists active staff for the assign drop-down", async () => {
    const res = await as.priya.get("/api/agents");
    expect(res.body).toEqual([
      { username: "team.lead", displayName: "Team Lead", role: "lead" },
      { username: "marcus.l", displayName: "Marcus", role: "agent" },
      { username: "priya.n", displayName: "Priya", role: "agent" },
    ]);
  });
});
