import { describe, expect, it } from "vitest";
import { databaseTarget, describeTarget, openDatabase } from "../src/db.js";
import { toPositional } from "../src/database/postgres.js";
import { openTestDatabase, setup, usingPostgres } from "./helpers.js";

const T = "2026-12-01T09:00:00.000Z";
const insertTicket = (q, title = "Printer offline") =>
  q.get(`
    INSERT INTO tickets (title, description, category, requester_email, impact, urgency, priority,
      created_at, updated_at, response_due_at, resolve_due_at)
    VALUES (?, 'Shows offline.', 'Hardware', 'a@example.edu', 'Low', 'Low', 'P4', ?, ?, ?, ?)
    RETURNING id`, [title, T, T, T, T]);
const count = async (db, table) => (await db.get(`SELECT COUNT(*) AS n FROM ${table}`)).n;

describe("choosing the database", () => {
  it("uses PostgreSQL when DATABASE_URL is set, otherwise the SQLite file", () => {
    expect(databaseTarget({ DATABASE_URL: "postgres://u:p@db/sd", DATABASE_FILE: "x.db" })).toBe("postgres://u:p@db/sd");
    expect(databaseTarget({ DATABASE_FILE: "/data/sd.db" })).toBe("/data/sd.db");
    expect(databaseTarget({})).toBe("service-desk.db");
  });

  it("never prints the password from a connection string", () => {
    expect(describeTarget("postgres://desk:s3cret@db.internal:5432/servicedesk")).toBe("PostgreSQL (db.internal:5432/servicedesk)");
    expect(describeTarget("postgresql://desk:s3cret@localhost/sd")).not.toContain("s3cret");
    expect(describeTarget(":memory:")).toBe("SQLite (:memory:)");
  });

  it("numbers placeholders for PostgreSQL and leaves question marks in quoted text alone", () => {
    expect(toPositional("SELECT * FROM t WHERE a = ? AND b = ?")).toBe("SELECT * FROM t WHERE a = $1 AND b = $2");
    expect(toPositional("SELECT 'why?' AS \"q?\", ? AS x")).toBe("SELECT 'why?' AS \"q?\", $1 AS x");
    expect(toPositional("SELECT 'it''s?', ?")).toBe("SELECT 'it''s?', $1");
  });

  it(`this run uses ${usingPostgres ? "PostgreSQL" : "SQLite"}`, async () => {
    const db = await openTestDatabase();
    expect(db.dialect).toBe(usingPostgres ? "postgres" : "sqlite");
    const { as } = await setup();
    expect((await as.lead.get("/api/health")).body).toEqual({ status: "ok", database: db.dialect });
  });
});

describe("the storage interface (same behaviour on both databases)", () => {
  it("returns plain rows, row counts and the new id from INSERT … RETURNING", async () => {
    const db = await openTestDatabase();
    const { id } = await insertTicket(db);
    expect(id).toBe(1);
    const row = await db.get("SELECT id, title, created_at FROM tickets WHERE id = ?", [id]);
    // Times come back as the same ISO strings on both (timestamptz on PostgreSQL).
    expect(row).toEqual({ id: 1, title: "Printer offline", created_at: T });
    expect(await db.get("SELECT id FROM tickets WHERE id = ?", [99])).toBeUndefined();
    expect(await db.run("UPDATE tickets SET assignee = ? WHERE id = ?", ["priya.n", id])).toEqual({ changes: 1 });
    expect(await db.run("DELETE FROM tickets WHERE id = ?", [99])).toEqual({ changes: 0 });
    expect(await count(db, "tickets")).toBe(1); // COUNT(*) is a number, not a string
  });

  it("rolls the whole transaction back when anything in it fails", async () => {
    const db = await openTestDatabase();
    await expect(db.transaction(async (tx) => {
      await insertTicket(tx);
      await insertTicket(tx, "Second");
      throw new Error("validation failed half-way");
    })).rejects.toThrow("half-way");
    expect(await count(db, "tickets")).toBe(0);

    const result = await db.transaction(async (tx) => (await insertTicket(tx)).id);
    expect(result).toBe(await (await db.get("SELECT MAX(id) AS id FROM tickets")).id);
  });

  it("a statement sent while another request's transaction is open is not part of it", async () => {
    const db = await openTestDatabase();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const failing = db.transaction(async (tx) => {
      await insertTicket(tx, "Inside the transaction");
      await gate; // another request runs while this transaction waits
      throw new Error("roll back");
    });
    const outside = insertTicket(db, "Other request");
    release();
    await expect(failing).rejects.toThrow("roll back");
    await outside;
    expect((await db.all("SELECT title FROM tickets")).map((r) => r.title)).toEqual(["Other request"]);
  });

  it("recognises unique-key violations from either database", async () => {
    const db = await openTestDatabase();
    const add = (username) => db.run(
      "INSERT INTO users (username, display_name, email, role, password_hash, created_at) VALUES (?, 'X', ?, 'agent', 'h', ?)",
      [username, `${username}@example.com`, T]
    );
    await add("sam");
    const error = await add("sam").catch((e) => e);
    expect(db.isUniqueViolation(error)).toBe(true);
    expect(db.isUniqueViolation(new Error("something else"))).toBe(false);
  });
});

describe("two people changing the same ticket at the same moment", () => {
  it("only one of two identical status changes goes through; the other sees the new status", async () => {
    const { as } = await setup();
    const { id } = (await as.jane.post("/api/tickets").send({
      title: "VPN drops every hour", description: "The VPN disconnects about once an hour.",
      category: "Network", impact: "Medium", urgency: "Medium",
    })).body;
    await as.lead.patch(`/api/tickets/${id}/assignee`).send({ assignee: "priya.n" });

    const results = await Promise.all([
      as.priya.patch(`/api/tickets/${id}/status`).send({ status: "In Progress" }),
      as.priya.patch(`/api/tickets/${id}/status`).send({ status: "In Progress" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const changes = (await as.priya.get(`/api/tickets/${id}/history`)).body
      .filter((e) => e.type === "status_change" && e.toValue === "In Progress");
    expect(changes).toHaveLength(1); // one audit entry, not two
  });

  it("parallel notes are all kept, in order, with the ticket's last-updated time from the last one", async () => {
    let clock = new Date("2026-12-01T09:00:00.000Z");
    const { as } = await setup({ now: () => (clock = new Date(clock.getTime() + 1000)) });
    const { id } = (await as.jane.post("/api/tickets").send({
      title: "Laptop will not charge", description: "The charging light stays off.",
      category: "Hardware", impact: "Low", urgency: "Low",
    })).body;
    await Promise.all(Array.from({ length: 12 }, (_, i) =>
      as.lead.post(`/api/tickets/${id}/comments`).send({ note: `Note ${i}`, visibility: "internal" })));
    const notes = (await as.lead.get(`/api/tickets/${id}/history`)).body.filter((e) => e.type === "comment");
    expect(notes).toHaveLength(12);
    const ticket = (await as.lead.get(`/api/tickets/${id}`)).body;
    expect(ticket.updatedAt).toBe(notes.map((n) => n.createdAt).sort().at(-1));
  });

  it("linking the same article twice at once gives one link and one 409", async () => {
    const { as } = await setup();
    const { id: ticketId } = (await as.jane.post("/api/tickets").send({
      title: "Printer jams again", description: "Paper jam every few pages.",
      category: "Hardware", impact: "Low", urgency: "Low",
    })).body;
    const { id: articleId } = (await as.priya.post("/api/kb/articles").send({
      title: "Printer jams again and again", category: "Hardware",
      symptoms: "The printer shows a paper jam every few pages.", resolution: "Remove torn paper and check the rollers.",
    })).body;
    const results = await Promise.all([1, 2].map(() =>
      as.priya.post(`/api/tickets/${ticketId}/articles`).send({ articleId })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await as.priya.get(`/api/tickets/${ticketId}/articles`)).body).toHaveLength(1);
  });
});

describe.runIf(usingPostgres)("PostgreSQL schema", () => {
  it("stores times as timestamptz, not text", async () => {
    const db = await openTestDatabase();
    const types = await db.all(`
      SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'tickets' AND column_name LIKE '%_at'`);
    expect(types.length).toBeGreaterThanOrEqual(6);
    expect(new Set(types.map((t) => t.data_type))).toEqual(new Set(["timestamp with time zone"]));
  });

  it("refuses to change an audit entry (append-only trigger)", async () => {
    const db = await openTestDatabase();
    const { id } = await insertTicket(db);
    await db.run("INSERT INTO ticket_events (ticket_id, type, actor, created_at) VALUES (?, 'created', 'a', ?)", [id, T]);
    await expect(db.run("UPDATE ticket_events SET actor = 'someone else'")).rejects.toThrow(/append-only/);
    // Deleting a ticket still removes its events with it.
    await db.run("DELETE FROM tickets WHERE id = ?", [id]);
    expect(await count(db, "ticket_events")).toBe(0);
  });

  it("treats usernames and emails as the same whatever their case", async () => {
    const db = await openTestDatabase();
    await db.run("INSERT INTO users (username, display_name, email, role, password_hash, created_at) VALUES ('Sam.O', 'Sam', 'sam@example.com', 'lead', 'h', ?)", [T]);
    const error = await db.run("INSERT INTO users (username, display_name, email, role, password_hash, created_at) VALUES ('sam.o', 'Sam', 'other@example.com', 'lead', 'h', ?)", [T]).catch((e) => e);
    expect(db.isUniqueViolation(error)).toBe(true);
  });

  it("refuses values the app would never write (CHECK constraints)", async () => {
    const db = await openTestDatabase();
    await expect(db.run(`
      INSERT INTO tickets (title, description, category, requester_email, impact, urgency, priority, status,
        created_at, updated_at, response_due_at, resolve_due_at)
      VALUES ('t', 'd', 'Other', 'a@b.c', 'Low', 'Low', 'P9', 'Done', ?, ?, ?, ?)`, [T, T, T, T]))
      .rejects.toThrow(/violates check constraint/);
  });

  it("can be opened twice on the same schema without errors (tables already there)", async () => {
    const db = await openTestDatabase();
    await insertTicket(db);
    const again = await openDatabase(process.env.TEST_DATABASE_URL, { schema: await db.get("SELECT current_schema() AS s").then((r) => r.s) });
    expect(await count(again, "tickets")).toBe(1);
    await again.close();
  });
});
