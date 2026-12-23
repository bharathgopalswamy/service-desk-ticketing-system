import { beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  CATEGORY_BONUS, scoreArticle, searchArticles, suggestArticles, SUGGESTION_MIN_SCORE, tokenize,
} from "../src/domain/knowledge.js";
import { canArchiveArticle, canEditArticle, canLinkArticles, canViewArticle } from "../src/domain/permissions.js";
import { openDatabase } from "../src/db.js";
import { createReports } from "../src/reports.js";
import { DEMO_ARTICLES, seed, seedKnowledge } from "../src/seed.js";
import { createKnowledgeRepository } from "../src/knowledgeRepository.js";
import { openTestDatabase, setup } from "./helpers.js";

const article = (overrides = {}) => ({
  id: 1, title: "Printer jams again and again", category: "Hardware", status: "published", linkCount: 0,
  symptoms: "The printer shows a paper jam every few pages.",
  resolution: "Remove torn paper, load a new pack, check the rollers.",
  ...overrides,
});

describe("tokenize", () => {
  it("lower-cases, drops stopwords and short words, and keeps each word once", () => {
    expect(tokenize("The printer is NOT working and the printer jams!")).toEqual(["printer", "jam"]);
    expect(tokenize("")).toEqual([]);
    expect(tokenize(undefined)).toEqual([]);
  });

  it("treats spelling variants as the same word", () => {
    expect(tokenize("Wi-Fi")).toEqual(tokenize("wifi"));
    expect(tokenize("printers crashes mailboxes passwords connecting batteries"))
      .toEqual(["printer", "crash", "mailbox", "password", "connect", "battery"]);
    // Words ending in "ss" are not plurals.
    expect(tokenize("access address")).toEqual(["access", "address"]);
  });

  it("keeps letters with accents and numbers", () => {
    expect(tokenize("Réseau étudiant 802.1x")).toEqual(["réseau", "étudiant", "802", "1x"]);
  });
});

describe("scoring and ranking (domain)", () => {
  it("weights title 3, symptoms 2, resolution 1, each word once per field", () => {
    expect(scoreArticle(["printer"], article())).toEqual({ score: 5, wordScore: 5, matched: ["printer"] });
    expect(scoreArticle(["roller"], article())).toEqual({ score: 1, wordScore: 1, matched: ["roller"] });
    expect(scoreArticle(["printer"], article({ symptoms: "printer printer printer" })).score).toBe(5);
    expect(scoreArticle(["vpn"], article())).toEqual({ score: 0, wordScore: 0, matched: [] });
  });

  it("adds the category bonus only when a word matched", () => {
    expect(scoreArticle(["printer"], article(), { category: "Hardware" }).score).toBe(5 + CATEGORY_BONUS);
    expect(scoreArticle(["vpn"], article(), { category: "Hardware" }).score).toBe(0);
  });

  const articles = [
    article(),
    article({ id: 2, title: "Shared drive access", category: "Access", symptoms: "Access denied on a folder.", resolution: "Ask for group access." }),
    article({ id: 3, title: "Old printer driver", status: "archived", linkCount: 9 }),
    article({ id: 4, title: "Printer offline after an update", linkCount: 2, symptoms: "Shows offline.", resolution: "Restart the spooler." }),
  ];

  it("search returns matches best first and leaves out archived articles", () => {
    const ids = searchArticles("printer jam", articles).map((r) => r.article.id);
    expect(ids).toEqual([1, 4]);
    expect(searchArticles("vpn", articles)).toEqual([]);
  });

  it("an empty search lists every current article, most used first; category and limit narrow it", () => {
    expect(searchArticles("", articles).map((r) => r.article.id)).toEqual([4, 2, 1]);
    expect(searchArticles("", articles, { category: "Access" }).map((r) => r.article.id)).toEqual([2]);
    expect(searchArticles("", articles, { limit: 1 })).toHaveLength(1);
  });

  it("staff browsing can include archived articles, always after current ones", () => {
    const ids = searchArticles("printer", articles, { includeArchived: true }).map((r) => r.article.id);
    expect(ids).toEqual([1, 4, 3]);
  });

  it("ties go to the article used on more tickets", () => {
    const twins = [article({ id: 7, linkCount: 0 }), article({ id: 8, linkCount: 5 })];
    expect(searchArticles("printer", twins).map((r) => r.article.id)).toEqual([8, 7]);
  });

  it("suggestions need enough word matches; the category only changes the order", () => {
    const ticket = { title: "Library printer keeps jamming", description: "Paper jam on every page.", category: "Hardware" };
    const result = suggestArticles(ticket, articles);
    expect(result.map((r) => r.article.id)).toEqual([1, 4]);
    expect(result[0].matched).toEqual(expect.arrayContaining(["printer", "jam", "paper"]));

    // One word only in the steps, in the same category: 1 + 2 bonus, not suggested.
    const weak = { title: "Spooler", description: "", category: "Hardware" };
    expect(scoreArticle(tokenize(weak.title), articles[3], { category: "Hardware" }).score).toBe(SUGGESTION_MIN_SCORE);
    expect(suggestArticles(weak, articles)).toEqual([]);
  });

  it("suggestions skip linked and archived articles and stop at the limit", () => {
    const ticket = { title: "Printer problem", description: "printer", category: "Hardware" };
    expect(suggestArticles(ticket, articles, { exclude: [1] }).map((r) => r.article.id)).toEqual([4]);
    expect(suggestArticles(ticket, articles, { limit: 1 })).toHaveLength(1);
    expect(suggestArticles({ title: "", description: "" }, articles)).toEqual([]);
  });
});

describe("knowledge base permissions (domain)", () => {
  const lead = { role: "lead" };
  const agent = { role: "agent" };
  const requester = { role: "requester" };
  const pub = { audience: "public", status: "published" };

  it("requesters read public, current articles only; staff read everything", () => {
    expect(canViewArticle(requester, pub)).toBe(true);
    expect(canViewArticle(requester, { ...pub, audience: "internal" })).toBe(false);
    expect(canViewArticle(requester, { ...pub, status: "archived" })).toBe(false);
    expect(canViewArticle(agent, { audience: "internal", status: "archived" })).toBe(true);
    expect(canViewArticle(null, pub)).toBe(false);
    expect(canViewArticle(agent, null)).toBe(false);
  });

  it("staff write and link; only leads archive; nobody links on a Closed ticket", () => {
    expect([requester, agent, lead].map(canEditArticle)).toEqual([false, true, true]);
    expect([requester, agent, lead].map(canArchiveArticle)).toEqual([false, false, true]);
    expect(canLinkArticles(agent, { status: "Resolved" })).toBe(true);
    expect(canLinkArticles(lead, { status: "Closed" })).toBe(false);
    expect(canLinkArticles(requester, { status: "New" })).toBe(false);
  });
});

const NEW_ARTICLE = {
  title: "VPN asks for a new certificate",
  category: "Network",
  symptoms: "The VPN client says the certificate has expired and will not connect.",
  resolution: "1. Open the VPN client settings.\n2. Choose Renew certificate.\n3. Sign in again.",
};

describe("knowledge base through the API", () => {
  let as;
  let db;
  let ticketId;

  beforeEach(async () => {
    ({ as, db } = await setup());
    ({ id: ticketId } = (await as.jane.post("/api/tickets").send({
      title: "VPN certificate expired",
      description: "My VPN client says the certificate expired and it will not connect.",
      category: "Network", impact: "Low", urgency: "Medium",
    })).body);
    await as.priya.patch(`/api/tickets/${ticketId}/assignee`).send({ assignee: "priya.n" });
  });

  const write = (agent, body = {}) => agent.post("/api/kb/articles").send({ ...NEW_ARTICLE, ...body });

  it("staff write articles (internal by default); requesters can't", async () => {
    const res = await write(as.priya);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      title: NEW_ARTICLE.title, audience: "internal", status: "published", version: 1,
      createdBy: "priya.n", updatedBy: "priya.n", linkCount: 0, permissions: { edit: true, archive: false },
    });
    expect((await write(as.jane)).status).toBe(403);
  });

  it("validates articles and lists every problem", async () => {
    const res = await as.priya.post("/api/kb/articles").send({ title: "VPN", category: "Phones", symptoms: "x", resolution: "", audience: "all" });
    expect(res.status).toBe(400);
    for (const field of ["title", "category", "symptoms", "resolution", "audience"]) expect(res.body.message).toContain(field);
    expect((await write(as.priya, { sourceTicketId: 999 })).body.message).toMatch(/sourceTicketId: no ticket/);
  });

  it("requesters only see public articles: in search and by id (internal → 404)", async () => {
    const internal = (await write(as.priya)).body;
    const pub = (await write(as.priya, { title: "Renew your VPN certificate", audience: "public" })).body;

    const staffSees = (await as.marcus.get("/api/kb/articles?q=vpn")).body.map((a) => a.id);
    expect(staffSees).toEqual(expect.arrayContaining([internal.id, pub.id]));
    const janeSees = (await as.jane.get("/api/kb/articles?q=vpn")).body;
    expect(janeSees.map((a) => a.id)).toEqual([pub.id]);
    expect(janeSees[0].permissions).toEqual({ edit: false, archive: false });
    expect(janeSees[0].matched).toEqual(["vpn"]);

    expect((await as.jane.get(`/api/kb/articles/${internal.id}`)).status).toBe(404);
    expect((await as.jane.get(`/api/kb/articles/${pub.id}`)).status).toBe(200);
    expect((await as.jane.get("/api/kb/articles/abc")).body.message).toMatch(/Article id/);
  });

  it("edits bump the version and record who changed it; no change, no new version", async () => {
    const { id } = (await write(as.priya)).body;
    const edited = await as.marcus.patch(`/api/kb/articles/${id}`).send({ audience: "public", title: "VPN certificate expired" });
    expect(edited.body).toMatchObject({ version: 2, audience: "public", updatedBy: "marcus.l", createdBy: "priya.n" });
    const same = await as.marcus.patch(`/api/kb/articles/${id}`).send({ audience: "public" });
    expect(same.body.version).toBe(2);
    expect((await as.marcus.patch(`/api/kb/articles/${id}`).send({})).status).toBe(400);
    expect((await as.jane.patch(`/api/kb/articles/${id}`).send({ title: "Hijacked title" })).status).toBe(403);
  });

  it("only a team lead archives and restores; archived articles drop out of search and suggestions", async () => {
    const { id } = (await write(as.priya, { audience: "public" })).body;
    expect((await as.priya.get(`/api/tickets/${ticketId}/suggested-articles`)).body.map((a) => a.id)).toEqual([id]);

    expect((await as.priya.patch(`/api/kb/articles/${id}/status`).send({ status: "archived" })).status).toBe(403);
    const archived = await as.lead.patch(`/api/kb/articles/${id}/status`).send({ status: "archived" });
    expect(archived.body).toMatchObject({ status: "archived", version: 2, updatedBy: "team.lead" });

    expect((await as.priya.get(`/api/tickets/${ticketId}/suggested-articles`)).body).toEqual([]);
    expect((await as.jane.get("/api/kb/articles?q=vpn")).body).toEqual([]);
    expect((await as.jane.get(`/api/kb/articles/${id}`)).status).toBe(404);
    // Staff still find it (marked archived), e.g. to restore it.
    expect((await as.priya.get("/api/kb/articles?q=vpn")).body.map((a) => [a.id, a.status])).toEqual([[id, "archived"]]);
    const linkArchived = await as.priya.post(`/api/tickets/${ticketId}/articles`).send({ articleId: id });
    expect(linkArchived.status).toBe(409);

    expect((await as.lead.patch(`/api/kb/articles/${id}/status`).send({ status: "published" })).body.status).toBe("published");
  });

  it("a ticket being written gets suggestions by the same rule; requesters only public ones", async () => {
    const internal = (await write(as.priya)).body;
    const pub = (await write(as.priya, { title: "Renew your VPN certificate", audience: "public" })).body;
    const draft = "/api/kb/suggestions?title=VPN%20certificate%20expired&category=Network";
    expect((await as.priya.get(draft)).body.map((a) => a.id).sort()).toEqual([internal.id, pub.id].sort());
    const janes = (await as.jane.get(draft)).body;
    expect(janes.map((a) => a.id)).toEqual([pub.id]);
    expect(janes[0].matched).toEqual(expect.arrayContaining(["vpn", "certificate"]));
    // One passing word in the steps is not enough.
    expect((await as.jane.get("/api/kb/suggestions?title=Open%20settings")).body).toEqual([]);
    expect((await as.jane.get("/api/kb/suggestions?category=Phones")).status).toBe(400);
  });

  it("suggestions explain the match and are for staff only", async () => {
    const { id } = (await write(as.priya)).body;
    const res = await as.priya.get(`/api/tickets/${ticketId}/suggested-articles`);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ id, title: NEW_ARTICLE.title });
    expect(res.body[0].matched).toEqual(expect.arrayContaining(["vpn", "certificate", "expired"]));
    expect((await as.jane.get(`/api/tickets/${ticketId}/suggested-articles`)).status).toBe(403);
  });

  it("linking is audited, can't be doubled, and removes the article from suggestions", async () => {
    const { id } = (await write(as.priya, { audience: "public" })).body;
    const linked = await as.marcus.post(`/api/tickets/${ticketId}/articles`).send({ articleId: id });
    expect(linked.status).toBe(201);
    expect(linked.body).toMatchObject({ id, linkedBy: "marcus.l", linkCount: 1 });

    expect((await as.marcus.post(`/api/tickets/${ticketId}/articles`).send({ articleId: id })).status).toBe(409);
    expect((await as.marcus.post(`/api/tickets/${ticketId}/articles`).send({ articleId: 999 })).status).toBe(404);
    expect((await as.jane.post(`/api/tickets/${ticketId}/articles`).send({ articleId: id })).status).toBe(403);
    expect((await as.priya.get(`/api/tickets/${ticketId}/suggested-articles`)).body).toEqual([]);

    const history = (await as.priya.get(`/api/tickets/${ticketId}/history`)).body;
    expect(history.at(-1)).toMatchObject({
      type: "article_linked", toValue: String(id), note: NEW_ARTICLE.title, actor: "marcus.l", visibility: "public",
    });

    expect((await as.marcus.delete(`/api/tickets/${ticketId}/articles/${id}`)).status).toBe(204);
    expect((await as.marcus.delete(`/api/tickets/${ticketId}/articles/${id}`)).status).toBe(404);
    expect((await as.priya.get(`/api/tickets/${ticketId}/articles`)).body).toEqual([]);
    expect((await as.priya.get(`/api/tickets/${ticketId}/history`)).body.at(-1).type).toBe("article_unlinked");
  });

  it("requesters see public linked articles only; links to staff-only articles stay off their timeline", async () => {
    const internal = (await write(as.priya)).body;
    const pub = (await write(as.priya, { title: "Renew your VPN certificate", audience: "public" })).body;
    await as.priya.post(`/api/tickets/${ticketId}/articles`).send({ articleId: internal.id });
    await as.priya.post(`/api/tickets/${ticketId}/articles`).send({ articleId: pub.id });

    expect((await as.priya.get(`/api/tickets/${ticketId}/articles`)).body.map((a) => a.id)).toEqual([internal.id, pub.id]);
    expect((await as.jane.get(`/api/tickets/${ticketId}/articles`)).body.map((a) => a.id)).toEqual([pub.id]);
    const timeline = JSON.stringify((await as.jane.get(`/api/tickets/${ticketId}/history`)).body);
    expect(timeline).toContain("Renew your VPN certificate");
    expect(timeline).not.toContain(NEW_ARTICLE.title);
    // Someone else's ticket stays a 404.
    expect((await as.omar.get(`/api/tickets/${ticketId}/articles`)).status).toBe(404);
  });

  it("closed tickets can't gain or lose links", async () => {
    const { id } = (await write(as.priya)).body;
    await as.priya.post(`/api/tickets/${ticketId}/articles`).send({ articleId: id });
    await as.priya.patch(`/api/tickets/${ticketId}/status`).send({ status: "In Progress" });
    await as.priya.patch(`/api/tickets/${ticketId}/status`).send({ status: "Resolved", note: "Renewed the certificate." });
    await as.priya.patch(`/api/tickets/${ticketId}/status`).send({ status: "Closed" });

    expect((await as.priya.get(`/api/tickets/${ticketId}`)).body.permissions.linkArticles).toBe(false);
    const other = (await write(as.priya, { title: "Another VPN article" })).body;
    expect((await as.lead.post(`/api/tickets/${ticketId}/articles`).send({ articleId: other.id })).status).toBe(409);
    expect((await as.lead.delete(`/api/tickets/${ticketId}/articles/${id}`)).status).toBe(409);
  });

  it("an article written from a ticket links back to it in the same step (not if the ticket is closed)", async () => {
    const res = await write(as.priya, { sourceTicketId: ticketId });
    expect(res.body).toMatchObject({ sourceTicketId: ticketId, linkCount: 1 });
    expect((await as.priya.get(`/api/tickets/${ticketId}/articles`)).body.map((a) => a.id)).toEqual([res.body.id]);

    // A closed ticket: the article remembers its source but no link is added.
    const repo = createKnowledgeRepository(db);
    await db.run("UPDATE tickets SET status = 'Closed' WHERE id = ?", [ticketId]);
    const fromClosed = await repo.create({ ...NEW_ARTICLE, sourceTicketId: ticketId }, "priya.n");
    expect(fromClosed).toMatchObject({ sourceTicketId: ticketId, linkCount: 0 });
  });

  it("the report counts resolved tickets with an article and the most-used articles", async () => {
    const { id } = (await write(as.priya)).body;
    await as.priya.post(`/api/tickets/${ticketId}/articles`).send({ articleId: id });
    await as.priya.patch(`/api/tickets/${ticketId}/status`).send({ status: "In Progress" });
    await as.priya.patch(`/api/tickets/${ticketId}/status`).send({ status: "Resolved", note: "Renewed the certificate." });

    const { id: second } = (await as.jane.post("/api/tickets").send({
      title: "Laptop fan is loud", description: "Fan is very loud since the update.",
      category: "Hardware", impact: "Low", urgency: "Low",
    })).body;
    await as.lead.patch(`/api/tickets/${second}/assignee`).send({ assignee: "priya.n" });
    await as.priya.patch(`/api/tickets/${second}/status`).send({ status: "In Progress" });
    await as.priya.patch(`/api/tickets/${second}/status`).send({ status: "Resolved", note: "Cleaned the fan." });

    const { knowledge } = (await as.lead.get("/api/reports/summary")).body;
    expect(knowledge).toEqual({
      articles: 1, resolvedWithArticle: 1, linkedResolutionPercent: 50,
      topArticles: [{ id, title: NEW_ARTICLE.title, audience: "internal", links: 1 }],
    });
  });
});

describe("knowledge base on empty and older databases", () => {
  it("the report has no link rate before anything is resolved", async () => {
    const db = await openTestDatabase();
    expect((await createReports(db).summary()).knowledge).toEqual({
      articles: 0, resolvedWithArticle: 0, linkedResolutionPercent: null, topArticles: [],
    });
  });

  // SQLite only (a file from an older version), whichever database the suite runs on.
  it("a SQLite database from before the knowledge base gets the new tables on start-up, with its data untouched", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sd-kb-")), "old.db");
    const old = await openDatabase(file);
    await seed(old, { now: new Date("2026-12-01T12:00:00Z") });
    await old.exec("DROP TABLE ticket_articles; DROP TABLE kb_articles;"); // as main's v0.4a database was
    const events = (await old.get("SELECT COUNT(*) AS n FROM ticket_events")).n;
    await old.close();

    const db = await openDatabase(file);
    expect((await db.get("SELECT COUNT(*) AS n FROM ticket_events")).n).toBe(events);
    expect((await db.get("SELECT COUNT(*) AS n FROM kb_articles")).n).toBe(0);
    expect(await seedKnowledge(db)).toBe(DEMO_ARTICLES.length);
    await db.close();
  });
});

describe("demo knowledge base", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  let db;
  let kb;

  beforeEach(async () => {
    db = await openTestDatabase();
    await seed(db, { now });
    await seedKnowledge(db, { now });
    kb = createKnowledgeRepository(db);
  });

  it("loads every demo article, one of them archived, with fictional authors from the demo staff", async () => {
    const all = await kb.list();
    expect(all).toHaveLength(DEMO_ARTICLES.length);
    expect(all.filter((a) => a.status === "archived")).toHaveLength(1);
    expect(new Set(all.map((a) => a.audience))).toEqual(new Set(["public", "internal"]));
  });

  it("links articles to demo tickets after those tickets' last change, never in the future", async () => {
    const links = (await db.all(`
      SELECT ta.linked_at, t.created_at FROM ticket_articles ta JOIN tickets t ON t.id = ta.ticket_id`));
    expect(links.length).toBeGreaterThanOrEqual(3);
    for (const link of links) {
      expect(link.linked_at > link.created_at).toBe(true);
      expect(Date.parse(link.linked_at)).toBeLessThanOrEqual(now.getTime());
    }
    // Every link has its audit event.
    const events = (await db.get("SELECT COUNT(*) AS n FROM ticket_events WHERE type = 'article_linked'")).n;
    expect(events).toBe(links.length);
  });

  it("suggests the right demo article for the open Wi-Fi and printer tickets", async () => {
    const tickets = (await db.all("SELECT id, title, description, category FROM tickets"));
    const current = await kb.list({ includeArchived: false });
    const top = (title) => {
      const ticket = tickets.find((t) => t.title.startsWith(title));
      return suggestArticles(ticket, current)[0]?.article.title;
    };
    expect(top("Wi-Fi down")).toBe("Laptop can't see or join the office Wi-Fi");
    expect(top("Printer jams")).toBe("Printer jams again and again");
    expect(top("New hire")).toBe("New account says 'user not provisioned'");
  });

  it("the demo report shows the knowledge base in use", async () => {
    const { knowledge } = await createReports(db, { now: () => now }).summary();
    expect(knowledge.articles).toBe(DEMO_ARTICLES.length - 1);
    expect(knowledge.resolvedWithArticle).toBe(2);
    expect(knowledge.topArticles.length).toBeGreaterThan(0);
  });
});
