import { beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { canViewEvent, noteDenied, noteVisibilities } from "../src/domain/permissions.js";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db.js";
import { DEMO_PASSWORD, seed, seedUsers } from "../src/seed.js";
import { openTestDatabase, setup } from "./helpers.js";

const lead = { username: "team.lead", email: "lead@example.com", role: "lead" };
const priya = { username: "priya.n", email: "priya@example.com", role: "agent" };
const jane = { username: "jane", email: "jane@example.com", role: "requester" };

describe("note visibility rules (domain)", () => {
  const janesTicket = { status: "In Progress", assignee: "priya.n", requesterEmail: "jane@example.com" };
  const omarsTicket = { ...janesTicket, requesterEmail: "omar@example.com" };

  it("staff write internal notes (the default) or public replies; requesters only public replies", () => {
    expect(noteVisibilities(priya, janesTicket)).toEqual(["internal", "public"]);
    expect(noteVisibilities(lead, omarsTicket)).toEqual(["internal", "public"]);
    expect(noteVisibilities(jane, janesTicket)).toEqual(["public"]);
    expect(noteVisibilities(jane, omarsTicket)).toEqual([]);
    expect(noteVisibilities(null, janesTicket)).toEqual([]);
  });

  it("explains why a note is refused", () => {
    expect(noteDenied(priya, janesTicket, "internal")).toBeNull();
    expect(noteDenied(jane, janesTicket, "public")).toBeNull();
    expect(noteDenied(jane, janesTicket, "internal")).toMatch(/Only service desk staff can add internal notes/);
  });

  it("internal events are for staff; every other event is shown to whoever sees the ticket", () => {
    const internal = { type: "comment", visibility: "internal" };
    const reply = { type: "comment", visibility: "public" };
    const resolved = { type: "status_change", visibility: "public" };
    expect([priya, lead, jane].map((u) => canViewEvent(u, internal))).toEqual([true, true, false]);
    expect([reply, resolved].every((e) => canViewEvent(jane, e))).toBe(true);
  });
});

describe("internal notes and public replies through the API", () => {
  let as;
  let id;

  beforeEach(async () => {
    ({ as } = await setup());
    ({ id } = (await as.jane.post("/api/tickets").send({
      title: "Laptop will not connect to Wi-Fi",
      description: "Since this morning my laptop cannot see the office network.",
      category: "Network", impact: "Medium", urgency: "High",
    })).body);
    await as.priya.patch(`/api/tickets/${id}/assignee`).send({ assignee: "priya.n" });
  });

  const notesIn = (history) => history.filter((e) => e.type === "comment").map((e) => [e.visibility, e.note]);

  it("a staff note is internal unless the agent chooses a public reply", async () => {
    const internal = await as.priya.post(`/api/tickets/${id}/comments`).send({ note: "Driver 22.1 known bad; rolling back." });
    expect(internal.status).toBe(201);
    expect(internal.body).toMatchObject({ type: "comment", visibility: "internal", actor: "priya.n" });

    const reply = await as.priya.post(`/api/tickets/${id}/comments`)
      .send({ note: "Please restart once the update finishes.", visibility: "public" });
    expect(reply.body).toMatchObject({ visibility: "public", note: "Please restart once the update finishes." });

    expect(notesIn((await as.priya.get(`/api/tickets/${id}/history`)).body)).toEqual([
      ["internal", "Driver 22.1 known bad; rolling back."],
      ["public", "Please restart once the update finishes."],
    ]);
  });

  it("the requester's timeline leaves out internal notes but keeps replies and status notes", async () => {
    await as.priya.post(`/api/tickets/${id}/comments`).send({ note: "Vendor ticket 55-120, do not share." });
    await as.priya.post(`/api/tickets/${id}/comments`).send({ note: "We are looking into it.", visibility: "public" });
    await as.priya.patch(`/api/tickets/${id}/status`).send({ status: "In Progress" });
    await as.priya.patch(`/api/tickets/${id}/status`).send({ status: "Resolved", note: "Rolled back the Wi-Fi driver." });

    const seen = (await as.jane.get(`/api/tickets/${id}/history`)).body;
    expect(seen.every((e) => e.visibility === "public")).toBe(true);
    expect(JSON.stringify(seen)).not.toContain("Vendor ticket");
    expect(notesIn(seen)).toEqual([["public", "We are looking into it."]]);
    // The resolution note explains the outcome to the requester, so it stays visible.
    expect(seen.at(-1)).toMatchObject({ type: "status_change", toValue: "Resolved", note: "Rolled back the Wi-Fi driver." });

    // Staff still see everything, in order.
    const staffView = (await as.marcus.get(`/api/tickets/${id}/history`)).body;
    expect(staffView).toHaveLength(seen.length + 1);
  });

  it("a requester's reply is public, and a requester cannot write an internal note", async () => {
    const reply = await as.jane.post(`/api/tickets/${id}/comments`).send({ note: "It is the 3rd floor laptop." });
    expect(reply.body).toMatchObject({ visibility: "public", actor: "jane" });

    const sneaky = await as.jane.post(`/api/tickets/${id}/comments`).send({ note: "hidden?", visibility: "internal" });
    expect(sneaky.status).toBe(403);
    expect(sneaky.body.message).toMatch(/Only service desk staff can add internal notes/);
    // Nothing was written.
    expect(notesIn((await as.priya.get(`/api/tickets/${id}/history`)).body)).toEqual([["public", "It is the 3rd floor laptop."]]);
  });

  it("rejects an unknown visibility", async () => {
    const res = await as.priya.post(`/api/tickets/${id}/comments`).send({ note: "x", visibility: "secret" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/visibility/);
  });

  it("the ticket tells the dashboard which kinds of note this user may add", async () => {
    expect((await as.priya.get(`/api/tickets/${id}`)).body.permissions.noteVisibilities).toEqual(["internal", "public"]);
    expect((await as.jane.get(`/api/tickets/${id}`)).body.permissions.noteVisibilities).toEqual(["public"]);
  });

  it("the database itself refuses any other visibility value", async () => {
    const db = await openTestDatabase();
    const t = "2026-12-01T09:00:00.000Z";
    const { id: ticketId } = await db.get(`
      INSERT INTO tickets (title, description, category, requester_email, impact, urgency, priority,
        created_at, updated_at, response_due_at, resolve_due_at)
      VALUES ('t', 'd', 'Other', 'a@b.c', 'Low', 'Low', 'P4', ?, ?, ?, ?) RETURNING id`, [t, t, t, t]);
    await expect(db.run("INSERT INTO ticket_events (ticket_id, type, actor, created_at, visibility) VALUES (?, 'comment', 'a', ?, 'secret')", [ticketId, t]))
      .rejects.toThrow(/CHECK constraint failed|violates check constraint/);
  });
});

describe("demo data", () => {
  it("Taylor (requester) sees the agent's question and her answer, not the agents' internal notes", async () => {
    const db = await openTestDatabase();
    const now = new Date("2026-11-26T12:00:00Z");
    await seed(db, { now });
    await seedUsers(db, { cost: 1024 });
    const app = createApp({ db, now: () => now, sessionHours: 24 * 30 });
    const signIn = async (username) => {
      const agent = request.agent(app);
      await agent.post("/api/auth/login").send({ username, password: DEMO_PASSWORD });
      return agent;
    };
    const taylor = await signIn("taylor.reid");
    const marcus = await signIn("marcus.l");

    const mailbox = (await taylor.get("/api/tickets")).body.find((t) => t.title.startsWith("Shared admissions mailbox"));
    const taylorSees = (await taylor.get(`/api/tickets/${mailbox.id}/history`)).body.filter((e) => e.type === "comment");
    expect(taylorSees.map((e) => e.actor)).toEqual(["marcus.l", "taylor.reid"]);

    const marcusSees = (await marcus.get(`/api/tickets/${mailbox.id}/history`)).body.filter((e) => e.type === "comment");
    expect(marcusSees.map((e) => e.visibility)).toEqual(["internal", "public", "public"]);
  });
});

describe("upgrading a database from before note visibility", () => {
  const OLD_EVENTS = `
    CREATE TABLE ticket_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, type TEXT NOT NULL,
      from_value TEXT, to_value TEXT, note TEXT, actor TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO ticket_events (ticket_id, type, to_value, note, actor, created_at) VALUES
      (1, 'created', 'New', NULL, 'jane', '2026-12-01T09:00:00.000Z'),
      (1, 'comment', NULL, 'Agent work note', 'priya.n', '2026-12-01T10:00:00.000Z'),
      (1, 'comment', NULL, 'Reply from the requester', 'jane', '2026-12-01T11:00:00.000Z'),
      (1, 'comment', NULL, 'Note from before sign-in existed', 'someone@example.edu', '2026-12-01T12:00:00.000Z'),
      (1, 'status_change', 'Resolved', 'Resolution note', 'priya.n', '2026-12-01T13:00:00.000Z');`;
  const visibilities = (db) =>
    db.prepare("SELECT type, actor, visibility FROM ticket_events ORDER BY id").all().map((r) => [r.type, r.actor, r.visibility]);

  it("keeps requesters' notes public and makes every other note internal (when in doubt, hide)", () => {
    // A v0.3 database: has users and the hold/calendar columns, no visibility yet.
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE tickets (id INTEGER PRIMARY KEY, on_hold_since TEXT, sla_calendar TEXT);
      CREATE TABLE users (username TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL);
      INSERT INTO users VALUES ('jane', 'requester'), ('priya.n', 'agent');
      ${OLD_EVENTS}`);

    expect(migrate(db)).toBe(true);
    expect(visibilities(db)).toEqual([
      ["created", "jane", "public"],
      ["comment", "priya.n", "internal"],
      ["comment", "jane", "public"],
      ["comment", "someone@example.edu", "internal"],
      ["status_change", "priya.n", "public"],
    ]);
    // Running it again changes nothing.
    expect(migrate(db)).toBe(false);
  });

  it("a database from before sign-in (no users table) hides all old notes", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE tickets (id INTEGER PRIMARY KEY, on_hold_since TEXT, sla_calendar TEXT); ${OLD_EVENTS}`);
    migrate(db);
    expect(visibilities(db).filter(([type]) => type === "comment").map(([, , v]) => v)).toEqual(["internal", "internal", "internal"]);
    expect(visibilities(db).filter(([type]) => type !== "comment").every(([, , v]) => v === "public")).toBe(true);
  });
});
