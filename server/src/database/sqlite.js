import { DatabaseSync } from "node:sqlite";
import { holdTimeFromHistory } from "../domain/sla.js";

/**
 * SQLite storage (the default): one file, or ":memory:" for tests and the
 * browser-test server. Uses Node's built-in `node:sqlite`, which is
 * synchronous; this adapter gives it the same async interface as the
 * PostgreSQL one (see ./index.js), so the rest of the app doesn't know
 * which database it is talking to.
 *
 * Text timestamps: every time is stored as an ISO 8601 UTC string
 * ("2026-12-23T19:44:00.000Z"), which sorts and compares correctly as text.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tickets (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT    NOT NULL,
  description     TEXT    NOT NULL,
  category        TEXT    NOT NULL,
  requester_email TEXT    NOT NULL,
  impact          TEXT    NOT NULL,
  urgency         TEXT    NOT NULL,
  priority        TEXT    NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'New',
  assignee        TEXT,
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL,
  first_response_at TEXT,
  resolved_at     TEXT,
  response_due_at TEXT    NOT NULL,
  resolve_due_at  TEXT    NOT NULL,   -- effective deadline: moves later after each hold
  on_hold_since   TEXT,               -- start of the current hold (SLA clock paused)
  sla_paused_ms   INTEGER NOT NULL DEFAULT 0, -- total time of finished holds (wall clock)
  sla_calendar    TEXT    NOT NULL DEFAULT '24x7' -- which hours count: '24x7' or 'business'
);

-- Audit trail: every change to a ticket is recorded, never edited.
CREATE TABLE IF NOT EXISTS ticket_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  type       TEXT    NOT NULL,          -- created | status_change | assigned | comment | sla_paused | sla_resumed | article_linked | article_unlinked
  from_value TEXT,
  to_value   TEXT,
  note       TEXT,
  actor      TEXT    NOT NULL,
  created_at TEXT    NOT NULL,
  -- 'internal' = staff-only work note; everything else is 'public' (the
  -- requester sees it on their ticket).
  visibility TEXT    NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal'))
);

-- Accounts. Passwords are stored only as scrypt hashes.
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  role          TEXT    NOT NULL CHECK (role IN ('requester', 'agent', 'lead')),
  password_hash TEXT    NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT    NOT NULL
);

-- Signed-in sessions. Only a SHA-256 hash of the cookie token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL,
  expires_at TEXT    NOT NULL
);

-- Knowledge base: how to fix a known problem. Written by staff; "public"
-- articles are also shown to requesters. Archived articles are kept (they
-- stay linked to old tickets) but are no longer suggested.
CREATE TABLE IF NOT EXISTS kb_articles (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  title            TEXT    NOT NULL,
  category         TEXT    NOT NULL,
  symptoms         TEXT    NOT NULL,   -- what the person sees (matched against new tickets)
  resolution       TEXT    NOT NULL,   -- the steps that fix it
  audience         TEXT    NOT NULL DEFAULT 'internal' CHECK (audience IN ('public', 'internal')),
  status           TEXT    NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'archived')),
  source_ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL, -- ticket it was written from
  version          INTEGER NOT NULL DEFAULT 1,
  created_by       TEXT    NOT NULL,
  created_at       TEXT    NOT NULL,
  updated_by       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL
);

-- Which articles were used on which tickets (many-to-many). Linking and
-- unlinking are also written to ticket_events, so the audit trail shows them.
CREATE TABLE IF NOT EXISTS ticket_articles (
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
  linked_by  TEXT    NOT NULL,
  linked_at  TEXT    NOT NULL,
  PRIMARY KEY (ticket_id, article_id)
);

CREATE INDEX IF NOT EXISTS idx_ticket_articles_article ON ticket_articles(article_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status   ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_requester ON tickets(requester_email COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tickets_priority ON tickets(priority);
CREATE INDEX IF NOT EXISTS idx_events_ticket    ON ticket_events(ticket_id);
`;

/**
 * Upgrades older databases in place. Each step checks for its own column,
 * so it runs once and does nothing afterwards. Returns true if anything changed.
 *
 *  1. v0.2 → hold columns: adds `on_hold_since` / `sla_paused_ms`, then
 *     replays each ticket's audit trail to credit holds that already
 *     happened, so old tickets get the deadlines they would have had.
 *  2. v0.3b → `sla_calendar`: existing tickets were created on the 24×7
 *     clock, so they keep '24x7' and their deadlines don't change. Only
 *     tickets created from now on use business hours.
 *  3. v0.4 → `ticket_events.visibility`: before this, every note was shown
 *     to the requester, but the dashboard called staff notes "work notes".
 *     When in doubt, hide: existing notes stay public only if a requester
 *     account wrote them; any other note (staff, or an unknown author from
 *     before sign-in existed) becomes internal.
 */
export function migrate(db) {
  const columns = () => db.prepare("PRAGMA table_info(tickets)").all().map((c) => c.name);
  let changed = false;

  if (!columns().includes("on_hold_since")) {
    inTransaction(db, () => addHoldColumns(db));
    changed = true;
  }
  if (!columns().includes("sla_calendar")) {
    inTransaction(db, () => db.exec("ALTER TABLE tickets ADD COLUMN sla_calendar TEXT NOT NULL DEFAULT '24x7'"));
    changed = true;
  }
  const eventColumns = db.prepare("PRAGMA table_info(ticket_events)").all().map((c) => c.name);
  if (!eventColumns.includes("visibility")) {
    inTransaction(db, () => addVisibilityColumn(db));
    changed = true;
  }
  return changed;
}

function inTransaction(db, work) {
  db.exec("BEGIN");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function addVisibilityColumn(db) {
  db.exec(`ALTER TABLE ticket_events ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'
           CHECK (visibility IN ('public', 'internal'))`);
  // A database from before sign-in (v0.2) has no users table: no note can be
  // shown to be a requester's, so all of them become internal.
  const hasUsers = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  db.exec(`
    UPDATE ticket_events SET visibility = 'internal'
    WHERE type = 'comment'
      ${hasUsers ? "AND actor NOT IN (SELECT username FROM users WHERE role = 'requester')" : ""}`);
}

function addHoldColumns(db) {
  db.exec("ALTER TABLE tickets ADD COLUMN on_hold_since TEXT");
  db.exec("ALTER TABLE tickets ADD COLUMN sla_paused_ms INTEGER NOT NULL DEFAULT 0");

  const held = db.prepare(`
    SELECT DISTINCT ticket_id AS id FROM ticket_events
    WHERE type = 'status_change' AND (to_value = 'On Hold' OR from_value = 'On Hold')`).all();
  const eventsOf = db.prepare(`
    SELECT type, from_value AS fromValue, to_value AS toValue, created_at AS createdAt
    FROM ticket_events WHERE ticket_id = ? ORDER BY id`);
  const update = db.prepare(`
    UPDATE tickets SET on_hold_since = ?, sla_paused_ms = ?,
      resolve_due_at = strftime('%Y-%m-%dT%H:%M:%fZ', resolve_due_at, '+' || (? / 1000.0) || ' seconds')
    WHERE id = ?`);

  for (const { id } of held) {
    const { pausedMs, onHoldSince } = holdTimeFromHistory(eventsOf.all(id));
    update.run(onHoldSince, pausedMs, pausedMs, id);
  }
}

/** SQLite result code for UNIQUE / PRIMARY KEY violations (extended codes 2067, 1555). */
const SQLITE_CONSTRAINT = 19;

/**
 * Opens a SQLite database and wraps it in the async interface.
 *
 * node:sqlite runs each statement synchronously, so two statements can never
 * overlap. A transaction is different: it spans several `await`s, and in that
 * gap another request could run a statement on the same connection, which
 * would silently become part of (and roll back with) the open transaction.
 * So every operation goes through one queue: a transaction holds the queue
 * until it commits or rolls back, and its own statements run directly.
 */
export function openSqlite(filename = ":memory:") {
  const raw = new DatabaseSync(filename);
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(SCHEMA);
  migrate(raw);

  let queue = Promise.resolve();
  function exclusive(work) {
    const result = queue.then(work);
    queue = result.catch(() => {}); // a failed operation must not block the next one
    return result;
  }

  const plain = (row) => (row ? { ...row } : undefined); // node:sqlite rows have no prototype
  const direct = {
    get: async (sql, params = []) => plain(raw.prepare(sql).get(...params)),
    all: async (sql, params = []) => raw.prepare(sql).all(...params).map(plain),
    run: async (sql, params = []) => ({ changes: Number(raw.prepare(sql).run(...params).changes) }),
    exec: async (sql) => { raw.exec(sql); },
  };

  const tx = {
    ...direct,
    dialect: "sqlite",
    forUpdate: "", // the queue already serialises transactions; SQLite has no row locks
    transaction: (work) => work(tx), // nested call: join the open transaction
  };

  return {
    dialect: "sqlite",
    forUpdate: "",
    get: (sql, params) => exclusive(() => direct.get(sql, params)),
    all: (sql, params) => exclusive(() => direct.all(sql, params)),
    run: (sql, params) => exclusive(() => direct.run(sql, params)),
    exec: (sql) => exclusive(() => direct.exec(sql)),
    transaction: (work) =>
      exclusive(async () => {
        raw.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(tx);
          raw.exec("COMMIT");
          return result;
        } catch (error) {
          raw.exec("ROLLBACK");
          throw error;
        }
      }),
    isUniqueViolation: (error) => error?.errcode % 256 === SQLITE_CONSTRAINT && /UNIQUE|PRIMARY KEY/.test(error.message),
    close: () => exclusive(async () => raw.close()),
    /** The underlying DatabaseSync, for the legacy-upgrade tests only. */
    raw,
  };
}
