import { TicketError } from "./ticketRepository.js";

function toArticle(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    symptoms: row.symptoms,
    resolution: row.resolution,
    audience: row.audience,
    status: row.status,
    sourceTicketId: row.source_ticket_id,
    version: row.version,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
    // How many tickets this article was used on.
    linkCount: row.link_count ?? 0,
  };
}

// Every article query adds its link count the same way.
const SELECT_ARTICLES = `
  SELECT a.*, (SELECT COUNT(*) FROM ticket_articles ta WHERE ta.article_id = a.id) AS link_count
  FROM kb_articles a`;

/**
 * Knowledge base storage: articles, and which tickets they were used on.
 * Who may do what is checked by the routes (domain/permissions.js); this
 * module enforces the data rules (no duplicate links, no linking archived
 * articles, no changes to Closed tickets).
 */
export function createKnowledgeRepository(db, { now = () => new Date() } = {}) {
  const addEvent = db.prepare(`
    INSERT INTO ticket_events (ticket_id, type, from_value, to_value, note, actor, created_at, visibility)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`);

  function inTransaction(work) {
    db.exec("BEGIN");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function getById(id) {
    return toArticle(db.prepare(`${SELECT_ARTICLES} WHERE a.id = ?`).get(id));
  }

  function requireArticle(id) {
    const article = getById(id);
    if (!article) throw new TicketError("Article not found.", 404);
    return article;
  }

  /** All articles; requesters' lists pass audience: "public" and leave out archived ones in SQL. */
  function list({ audience, includeArchived = true } = {}) {
    const conditions = [];
    const params = [];
    if (audience) { conditions.push("a.audience = ?"); params.push(audience); }
    if (!includeArchived) conditions.push("a.status = 'published'");
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    return db.prepare(`${SELECT_ARTICLES} ${where} ORDER BY a.id`).all(...params).map(toArticle);
  }

  function ticketStatus(ticketId) {
    const row = db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId);
    if (!row) throw new TicketError("Ticket not found.", 404);
    return row.status;
  }

  function linkInTransaction(ticketId, article, actor, timestamp) {
    db.prepare("INSERT INTO ticket_articles (ticket_id, article_id, linked_by, linked_at) VALUES (?, ?, ?, ?)")
      .run(ticketId, article.id, actor, timestamp);
    // The timeline entry has the same audience as the article, so a
    // requester never sees the title of a staff-only article.
    addEvent.run(ticketId, "article_linked", String(article.id), article.title, actor, timestamp, article.audience);
    db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(timestamp, ticketId);
  }

  /**
   * New article. With sourceTicketId (written from a ticket's resolution),
   * the article is linked to that ticket in the same transaction.
   */
  function create(input, actor) {
    const timestamp = now().toISOString();
    // Closed tickets can't change, but writing up a closed ticket is still
    // useful: the article records its source ticket without adding a link.
    const linkSource = input.sourceTicketId != null && ticketStatus(input.sourceTicketId) !== "Closed";
    return inTransaction(() => {
      const { lastInsertRowid } = db.prepare(`
        INSERT INTO kb_articles (title, category, symptoms, resolution, audience, status, source_ticket_id,
          version, created_by, created_at, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, 'published', ?, 1, ?, ?, ?, ?)`).run(
        input.title, input.category, input.symptoms, input.resolution, input.audience ?? "internal",
        input.sourceTicketId ?? null, actor, timestamp, actor, timestamp
      );
      const article = getById(Number(lastInsertRowid));
      if (linkSource) {
        linkInTransaction(input.sourceTicketId, article, actor, timestamp);
      }
      return getById(article.id);
    });
  }

  /** Changes some fields; each saved change bumps the version number. */
  function update(id, changes, actor) {
    const article = requireArticle(id);
    const fields = ["title", "category", "symptoms", "resolution", "audience"].filter(
      (f) => changes[f] !== undefined && changes[f] !== article[f]
    );
    if (!fields.length) return article;
    const timestamp = now().toISOString();
    db.prepare(`
      UPDATE kb_articles SET ${fields.map((f) => `${f} = ?`).join(", ")},
        version = version + 1, updated_by = ?, updated_at = ?
      WHERE id = ?`).run(...fields.map((f) => changes[f]), actor, timestamp, id);
    return getById(id);
  }

  function setStatus(id, status, actor) {
    const article = requireArticle(id);
    if (article.status === status) return article;
    db.prepare("UPDATE kb_articles SET status = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?")
      .run(status, actor, now().toISOString(), id);
    return getById(id);
  }

  /** Articles linked to a ticket, in the order they were linked. Requesters pass audience: "public". */
  function forTicket(ticketId, { audience } = {}) {
    return db.prepare(`
      SELECT a.*, ta.linked_by, ta.linked_at,
        (SELECT COUNT(*) FROM ticket_articles x WHERE x.article_id = a.id) AS link_count
      FROM ticket_articles ta JOIN kb_articles a ON a.id = ta.article_id
      WHERE ta.ticket_id = ? ${audience ? "AND a.audience = ?" : ""}
      ORDER BY ta.linked_at, a.id`)
      .all(...(audience ? [ticketId, audience] : [ticketId]))
      .map((row) => ({ ...toArticle(row), linkedBy: row.linked_by, linkedAt: row.linked_at }));
  }

  function link(ticketId, articleId, actor) {
    if (ticketStatus(ticketId) === "Closed") throw new TicketError("Closed tickets cannot be changed.", 409);
    const article = requireArticle(articleId);
    if (article.status === "archived") {
      throw new TicketError("This article is archived. Restore it or link a current article.", 409);
    }
    const existing = db.prepare("SELECT 1 FROM ticket_articles WHERE ticket_id = ? AND article_id = ?").get(ticketId, articleId);
    if (existing) throw new TicketError("This article is already linked to the ticket.", 409);
    inTransaction(() => linkInTransaction(ticketId, article, actor, now().toISOString()));
    return forTicket(ticketId).find((a) => a.id === articleId);
  }

  function unlink(ticketId, articleId, actor) {
    if (ticketStatus(ticketId) === "Closed") throw new TicketError("Closed tickets cannot be changed.", 409);
    const article = requireArticle(articleId);
    inTransaction(() => {
      const { changes } = db.prepare("DELETE FROM ticket_articles WHERE ticket_id = ? AND article_id = ?").run(ticketId, articleId);
      if (!changes) throw new TicketError("This article is not linked to the ticket.", 404);
      const timestamp = now().toISOString();
      addEvent.run(ticketId, "article_unlinked", String(article.id), article.title, actor, timestamp, article.audience);
      db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(timestamp, ticketId);
    });
  }

  return { create, update, setStatus, getById, requireArticle, list, forTicket, link, unlink };
}
