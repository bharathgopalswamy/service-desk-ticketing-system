import express from "express";
import path from "path";
import fs from "fs";
import { z } from "zod";
import { DEFAULT_SLA_POLICY, IMPACTS, PRIORITIES, SLA_TARGETS, URGENCIES } from "./domain/sla.js";
import { STATUSES } from "./domain/workflow.js";
import { createTicketRepository, TicketError } from "./ticketRepository.js";
import { createReports } from "./reports.js";
import { createKnowledgeRepository } from "./knowledgeRepository.js";
import { searchArticles, suggestArticles } from "./domain/knowledge.js";
import { createExports, EVENT_COLUMNS, TICKET_COLUMNS, toCsv } from "./exports.js";
import { AuthError, createAuth, createLoginThrottle, readCookie, SESSION_COOKIE, SESSION_HOURS } from "./auth.js";
import {
  ARTICLE_AUDIENCES, ARTICLE_STATUSES, articlePermissions, assignDenied, canArchiveArticle, canEditArticle,
  canViewArticle, canViewReports, canViewTicket, isStaff, NOTE_VISIBILITIES, noteDenied, noteVisibilities,
  statusDenied, ticketPermissions,
} from "./domain/permissions.js";

export const CATEGORIES = ["Hardware", "Software", "Network", "Access", "Email", "Other"];

const createTicketSchema = z.object({
  title: z.string().trim().min(5).max(120),
  description: z.string().trim().min(10).max(2000),
  category: z.enum(CATEGORIES),
  // Staff raising a ticket for someone (e.g. a phone call) give the requester's
  // email; for a requester it is always their own and this field is ignored.
  requesterEmail: z.email().optional(),
  impact: z.enum(IMPACTS),
  urgency: z.enum(URGENCIES),
});

const listQuerySchema = z.object({
  status: z.enum(STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  assignee: z.string().trim().min(1).optional(),
});

const assignSchema = z.object({ assignee: z.string().trim().min(1).max(80) });
const statusSchema = z.object({
  status: z.enum(STATUSES),
  note: z.string().trim().min(1).max(2000).optional(),
});
const commentSchema = z.object({
  note: z.string().trim().min(1).max(2000),
  // Optional: staff notes default to internal, requester notes are always public.
  visibility: z.enum(NOTE_VISIBILITIES).optional(),
});
// Export date range: local dates (the desk's time zone), both optional and inclusive.
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "not a real date");
const exportQuerySchema = z.object({ from: isoDate.optional(), to: isoDate.optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: "from must not be after to", path: ["from"] });

// Knowledge base articles.
const articleFields = {
  title: z.string().trim().min(5).max(120),
  category: z.enum(CATEGORIES),
  symptoms: z.string().trim().min(10).max(2000),
  resolution: z.string().trim().min(10).max(4000),
  audience: z.enum(ARTICLE_AUDIENCES),
};
const createArticleSchema = z.object({
  ...articleFields,
  audience: articleFields.audience.optional(), // internal unless the author chooses public
  sourceTicketId: z.number().int().positive().optional(),
});
const updateArticleSchema = z.object(Object.fromEntries(Object.entries(articleFields).map(([k, v]) => [k, v.optional()])))
  .refine((body) => Object.values(body).some((v) => v !== undefined), { message: "nothing to change" });
const articleStatusSchema = z.object({ status: z.enum(ARTICLE_STATUSES) });
const articleSearchSchema = z.object({
  q: z.string().max(200).optional(),
  category: z.enum(CATEGORIES).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
// Self-service suggestions while someone is still writing a ticket.
const suggestQuerySchema = z.object({
  title: z.string().max(120).optional(),
  description: z.string().max(2000).optional(),
  category: z.enum(CATEGORIES).optional(),
});
const linkArticleSchema = z.object({ articleId: z.number().int().positive() });

const loginSchema = z.object({
  username: z.string().trim().min(1).max(40),
  password: z.string().min(1).max(200),
});

function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
    throw new TicketError(`Invalid request. ${details.join("; ")}`, 400);
  }
  return result.data;
}

function parseId(raw, what = "Ticket") {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw new TicketError(`${what} id must be a positive integer.`, 400);
  return id;
}

function sessionCookie(req, token, maxAgeSeconds) {
  // Secure when the browser reached us over HTTPS (directly or via a proxy
  // such as Render's). Trusting X-Forwarded-Proto here can only make the
  // cookie stricter, never weaker.
  const https = req.secure || req.get("X-Forwarded-Proto") === "https";
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",          // not readable from JavaScript, so XSS can't steal it
    "SameSite=Lax",      // not sent on cross-site POST/PATCH (CSRF)
    `Max-Age=${maxAgeSeconds}`,
    ...(https ? ["Secure"] : []),
  ].join("; ");
}

/**
 * @param demoAccounts  { password, usernames } when the demo data is loaded,
 *                      so the sign-in page can list the demo accounts.
 * @param sessionHours  how long a sign-in lasts (8 h; tests that simulate
 *                      days of SLA time pass a longer value).
 */
export function createApp({
  db, now, clientDist, demoAccounts = null, sessionHours = SESSION_HOURS, slaPolicy = DEFAULT_SLA_POLICY,
} = {}) {
  const tickets = createTicketRepository(db, { now, slaPolicy });
  const reports = createReports(db, { now });
  const exports = createExports(db, { now });
  const knowledge = createKnowledgeRepository(db, { now });
  const auth = createAuth(db, { now, sessionHours });
  const throttle = createLoginThrottle({ now });
  const app = express();

  app.use(express.json({ limit: "20kb" }));

  // Who is signed in: the session cookie is looked up on every API request.
  app.use("/api", async (req, res, next) => {
    req.sessionToken = readCookie(req.get("Cookie"), SESSION_COOKIE);
    req.user = await auth.userForToken(req.sessionToken);
    next();
  });

  // Extra CSRF check on top of SameSite: a browser request that changes
  // something must come from this site.
  app.use("/api", (req, res, next) => {
    const origin = req.get("Origin");
    if (["GET", "HEAD", "OPTIONS"].includes(req.method) || !origin) return next();
    let host = null;
    try { host = new URL(origin).host; } catch { /* malformed Origin → rejected below */ }
    if (host !== req.get("Host")) return next(new AuthError("Cross-site request blocked.", 403));
    next();
  });

  const requireUser = (req, res, next) =>
    next(req.user ? undefined : new AuthError("Please sign in.", 401));
  const requireStaff = (req, res, next) =>
    next(isStaff(req.user) ? undefined : new AuthError("Only service desk staff can do that.", 403));

  // Also says which database is in use (sqlite or postgres), which the
  // Docker smoke tests check. A failing database query makes this a 500.
  app.get("/api/health", async (req, res) => {
    await db.get("SELECT 1 AS ok");
    res.json({ status: "ok", database: db.dialect });
  });

  app.get("/api/meta", (req, res) =>
    res.json({
      categories: CATEGORIES, impacts: IMPACTS, urgencies: URGENCIES, statuses: STATUSES, priorities: PRIORITIES,
      // The dashboard uses the same calendars to count down SLA time.
      sla: { targets: SLA_TARGETS, priorityCalendar: slaPolicy.priorityCalendar, calendars: slaPolicy.calendars },
    })
  );

  // ---- Authentication -------------------------------------------------------

  app.post("/api/auth/login", async (req, res) => {
    const { username, password } = parse(loginSchema, req.body);
    throttle.check(username);
    const session = await auth.signIn(username, password);
    if (!session) {
      throttle.fail(username);
      // Same message whether the username or the password was wrong.
      throw new AuthError("Incorrect username or password.", 401);
    }
    throttle.succeed(username);
    res.set("Set-Cookie", sessionCookie(req, session.token, sessionHours * 3600));
    res.json({ user: session.user, expiresAt: session.expiresAt.toISOString() });
  });

  app.post("/api/auth/logout", async (req, res) => {
    await auth.signOut(req.sessionToken);
    res.set("Set-Cookie", sessionCookie(req, "", 0));
    res.status(204).end();
  });

  // 200 with user: null when signed out, so the dashboard's first check
  // isn't reported as a failed request.
  app.get("/api/auth/me", (req, res) => res.json({ user: req.user }));

  app.get("/api/auth/demo", async (req, res) => {
    if (!demoAccounts) return res.json({ accounts: [], password: null });
    const accounts = [];
    for (const username of demoAccounts.usernames) {
      const row = await db.get(
        `SELECT username, display_name AS "displayName", role FROM users WHERE lower(username) = lower(?) AND active = 1`,
        [username]
      );
      if (row) accounts.push(row);
    }
    res.json({ accounts, password: demoAccounts.password });
  });

  app.get("/api/agents", requireUser, requireStaff, async (req, res) => {
    res.json((await auth.listStaff()).map(({ username, displayName, role }) => ({ username, displayName, role })));
  });

  // ---- Tickets ----------------------------------------------------------------

  app.use("/api/tickets", requireUser);

  const withPermissions = (user, ticket) => ({ ...ticket, permissions: ticketPermissions(user, ticket) });

  /** The ticket if this user may see it. Someone else's ticket is a 404, not a 403, so ids can't be probed. */
  async function visibleTicket(req) {
    const ticket = await tickets.getById(parseId(req.params.id));
    if (!canViewTicket(req.user, ticket)) throw new TicketError("Ticket not found.", 404);
    return ticket;
  }

  app.post("/api/tickets", async (req, res) => {
    const input = parse(createTicketSchema, req.body);
    if (!isStaff(req.user)) input.requesterEmail = req.user.email;
    if (!input.requesterEmail) throw new TicketError("Invalid request. requesterEmail: Required when staff raise a ticket for someone.", 400);
    res.status(201).json(withPermissions(req.user, await tickets.create(input, req.user.username)));
  });

  app.get("/api/tickets", async (req, res) => {
    const filters = parse(listQuerySchema, req.query);
    if (!isStaff(req.user)) filters.requesterEmail = req.user.email;
    res.json((await tickets.list(filters)).map((t) => withPermissions(req.user, t)));
  });

  app.get("/api/tickets/:id", async (req, res) => {
    res.json(withPermissions(req.user, await visibleTicket(req)));
  });

  app.get("/api/tickets/:id/history", async (req, res) => {
    // Requesters get their ticket's timeline without staff-only work notes.
    res.json(await tickets.history((await visibleTicket(req)).id, { includeInternal: isStaff(req.user) }));
  });

  app.patch("/api/tickets/:id/assignee", async (req, res) => {
    const ticket = await visibleTicket(req);
    const { assignee } = parse(assignSchema, req.body);
    if (ticket.status === "Closed") throw new TicketError("Closed tickets cannot be reassigned.", 409);
    const denied = assignDenied(req.user, ticket, assignee);
    if (denied) throw new AuthError(denied, 403);
    // Tickets can only go to real, active staff accounts (no typos in the queue).
    const staff = await auth.findActiveStaff(assignee);
    if (!staff) throw new TicketError(`"${assignee}" is not an active agent or team lead.`, 400);
    res.json(withPermissions(req.user, await tickets.assign(ticket.id, staff.username, req.user.username)));
  });

  app.patch("/api/tickets/:id/status", async (req, res) => {
    const ticket = await visibleTicket(req);
    const { status, note } = parse(statusSchema, req.body);
    const denied = statusDenied(req.user, ticket);
    if (denied) throw new AuthError(denied, 403);
    res.json(withPermissions(req.user, await tickets.changeStatus(ticket.id, status, req.user.username, note)));
  });

  app.post("/api/tickets/:id/comments", async (req, res) => {
    const ticket = await visibleTicket(req);
    const { note, visibility = noteVisibilities(req.user, ticket)[0] } = parse(commentSchema, req.body);
    const denied = noteDenied(req.user, ticket, visibility);
    if (denied) throw new AuthError(denied, 403);
    res.status(201).json(await tickets.addComment(ticket.id, note, req.user.username, visibility));
  });

  // ---- Knowledge base: linking articles to tickets ---------------------------------

  // Articles used on this ticket. Requesters only get the public ones (filtered in SQL).
  app.get("/api/tickets/:id/articles", async (req, res) => {
    const ticket = await visibleTicket(req);
    const audience = isStaff(req.user) ? undefined : "public";
    res.json(await knowledge.forTicket(ticket.id, { audience }));
  });

  // Up to three articles that match the ticket's words (staff only: it's a work aid).
  app.get("/api/tickets/:id/suggested-articles", requireStaff, async (req, res) => {
    const ticket = await visibleTicket(req);
    const linked = (await knowledge.forTicket(ticket.id)).map((a) => a.id);
    const suggestions = suggestArticles(ticket, await knowledge.list({ includeArchived: false }), { exclude: linked });
    res.json(suggestions.map(({ article, score, matched }) => ({ ...article, score, matched })));
  });

  app.post("/api/tickets/:id/articles", requireStaff, async (req, res) => {
    const ticket = await visibleTicket(req);
    const { articleId } = parse(linkArticleSchema, req.body);
    res.status(201).json(await knowledge.link(ticket.id, articleId, req.user.username));
  });

  app.delete("/api/tickets/:id/articles/:articleId", requireStaff, async (req, res) => {
    const ticket = await visibleTicket(req);
    await knowledge.unlink(ticket.id, parseId(req.params.articleId, "Article"), req.user.username);
    res.status(204).end();
  });

  // ---- Knowledge base: articles ----------------------------------------------------

  app.use("/api/kb", requireUser);

  const withArticlePermissions = (user, article) => ({ ...article, permissions: articlePermissions(user) });

  /** The article if this user may read it; otherwise 404, so staff-only titles can't be probed. */
  async function visibleArticle(req) {
    const article = await knowledge.getById(parseId(req.params.id, "Article"));
    if (!canViewArticle(req.user, article)) throw new TicketError("Article not found.", 404);
    return article;
  }

  // Search (or list, with no q). Requesters search public, published articles only.
  app.get("/api/kb/articles", async (req, res) => {
    const { q = "", category, limit } = parse(articleSearchSchema, req.query);
    const staff = isStaff(req.user);
    const articles = await knowledge.list(staff ? {} : { audience: "public", includeArchived: false });
    // Staff also see archived articles, after the current ones (they're never suggested).
    const results = searchArticles(q, articles, { category, limit, includeArchived: staff });
    res.json(results.map(({ article, matched }) => ({ ...withArticlePermissions(req.user, article), matched })));
  });

  // Suggestions for a ticket that hasn't been raised yet (the New ticket form),
  // by the same rule agents get on a ticket. Requesters: public articles only.
  app.get("/api/kb/suggestions", async (req, res) => {
    const draft = parse(suggestQuerySchema, req.query);
    const articles = await knowledge.list(isStaff(req.user) ? { includeArchived: false } : { audience: "public", includeArchived: false });
    res.json(suggestArticles(draft, articles).map(({ article, matched }) => ({ ...article, matched })));
  });

  app.get("/api/kb/articles/:id", async (req, res) => {
    res.json(withArticlePermissions(req.user, await visibleArticle(req)));
  });

  app.post("/api/kb/articles", async (req, res) => {
    if (!canEditArticle(req.user)) throw new AuthError("Only service desk staff can write knowledge articles.", 403);
    const input = parse(createArticleSchema, req.body);
    if (input.sourceTicketId != null && !(await tickets.getById(input.sourceTicketId))) {
      throw new TicketError("Invalid request. sourceTicketId: no ticket with that id.", 400);
    }
    res.status(201).json(withArticlePermissions(req.user, await knowledge.create(input, req.user.username)));
  });

  app.patch("/api/kb/articles/:id", async (req, res) => {
    if (!canEditArticle(req.user)) throw new AuthError("Only service desk staff can edit knowledge articles.", 403);
    const article = await visibleArticle(req);
    const changes = parse(updateArticleSchema, req.body);
    res.json(withArticlePermissions(req.user, await knowledge.update(article.id, changes, req.user.username)));
  });

  app.patch("/api/kb/articles/:id/status", async (req, res) => {
    const article = await visibleArticle(req);
    if (!canArchiveArticle(req.user)) throw new AuthError("Only a team lead can archive or restore articles.", 403);
    const { status } = parse(articleStatusSchema, req.body);
    res.json(withArticlePermissions(req.user, await knowledge.setStatus(article.id, status, req.user.username)));
  });

  app.get("/api/reports/summary", requireUser, async (req, res) => {
    if (!canViewReports(req.user)) throw new AuthError("Only service desk staff can see reports.", 403);
    res.json(await reports.summary());
  });

  // ---- CSV exports for Power BI / Excel (staff only, like reports) ------------

  function sendCsv(req, res, name, columns, rows) {
    const { from, to } = req.exportRange;
    const range = from || to ? `-${from ?? "start"}-to-${to ?? "latest"}` : "";
    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="service-desk-${name}${range}.csv"`,
      // Exports contain operational data: don't keep copies in shared caches.
      "Cache-Control": "no-store",
      "X-Row-Count": String(rows.length),
    });
    // The byte-order mark tells Excel the file is UTF-8.
    res.send(`\uFEFF${toCsv(columns, rows)}`);
  }

  app.use("/api/exports", requireUser, (req, res, next) => {
    if (!canViewReports(req.user)) throw new AuthError("Only service desk staff can export data.", 403);
    req.exportRange = parse(exportQuerySchema, req.query);
    next();
  });

  app.get("/api/exports/tickets.csv", async (req, res) =>
    sendCsv(req, res, "tickets", TICKET_COLUMNS, await exports.tickets(req.exportRange)));

  app.get("/api/exports/ticket-events.csv", async (req, res) =>
    sendCsv(req, res, "ticket-events", EVENT_COLUMNS, await exports.events(req.exportRange)));

  app.use("/api", (req, res) => res.status(404).json({ message: "Not found." }));

  // Serve the built React dashboard (production / Docker).
  if (clientDist && fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(clientDist, "index.html")));
  }

  // Central error handler: known errors keep their status; anything else
  // is logged and returned as a generic 500 without internal details.
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (error instanceof TicketError) return res.status(error.status).json({ message: error.message });
    if (error instanceof AuthError) return res.status(error.status).set(error.headers).json({ message: error.message });
    if (error?.type === "entity.parse.failed") return res.status(400).json({ message: "Malformed JSON." });
    console.error(error);
    return res.status(500).json({ message: "Something went wrong." });
  });

  return app;
}
