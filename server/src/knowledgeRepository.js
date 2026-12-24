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
 *
 * Linking reads the ticket with FOR UPDATE inside the transaction, so a
 * ticket can't be closed between the "is it closed?" check and the link.
 */
export function createKnowledgeRepository(db, { now = () => new Date() } = {}) {
  const addEvent = (q, ticketId, type, toValue, note, actor, createdAt, visibility) =>
    q.run(`
      INSERT INTO ticket_events (ticket_id, type, from_value, to_value, note, actor, created_at, visibility)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`, [ticketId, type, toValue, note, actor, createdAt, visibility]);

  async function getById(id, q = db) {
    return toArticle(await q.get(`${SELECT_ARTICLES} WHERE a.id = ?`, [id]));
  }

  async function requireArticle(id, q = db) {
    const article = await getById(id, q);
    if (!article) throw new TicketError("Article not found.", 404);
    return article;
  }

  /** All articles; requesters' lists pass audience: "public" and leave out archived ones in SQL. */
  async function list({ audience, includeArchived = true } = {}) {
    const conditions = [];
    const params = [];
    if (audience) { conditions.push("a.audience = ?"); params.push(audience); }
    if (!includeArchived) conditions.push("a.status = 'published'");
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    return (await db.all(`${SELECT_ARTICLES} ${where} ORDER BY a.id`, params)).map(toArticle);
  }

  /** The ticket's status, with the ticket row locked until the transaction ends. */
  async function lockedTicketStatus(tx, ticketId) {
    const row = await tx.get(`SELECT status FROM tickets WHERE id = ?${tx.forUpdate}`, [ticketId]);
    if (!row) throw new TicketError("Ticket not found.", 404);
    return row.status;
  }

  async function linkInTransaction(tx, ticketId, article, actor, timestamp) {
    try {
      await tx.run("INSERT INTO ticket_articles (ticket_id, article_id, linked_by, linked_at) VALUES (?, ?, ?, ?)",
        [ticketId, article.id, actor, timestamp]);
    } catch (error) {
      if (db.isUniqueViolation(error)) throw new TicketError("This article is already linked to the ticket.", 409);
      throw error;
    }
    // The timeline entry has the same audience as the article, so a
    // requester never sees the title of a staff-only article.
    await addEvent(tx, ticketId, "article_linked", String(article.id), article.title, actor, timestamp, article.audience);
    await tx.run("UPDATE tickets SET updated_at = ? WHERE id = ?", [timestamp, ticketId]);
  }

  /**
   * New article. With sourceTicketId (written from a ticket's resolution),
   * the article is linked to that ticket in the same transaction.
   */
  async function create(input, actor) {
    const timestamp = now().toISOString();
    return db.transaction(async (tx) => {
      // Closed tickets can't change, but writing up a closed ticket is still
      // useful: the article records its source ticket without adding a link.
      const linkSource = input.sourceTicketId != null && (await lockedTicketStatus(tx, input.sourceTicketId)) !== "Closed";
      const { id } = await tx.get(`
        INSERT INTO kb_articles (title, category, symptoms, resolution, audience, status, source_ticket_id,
          version, created_by, created_at, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, 'published', ?, 1, ?, ?, ?, ?)
        RETURNING id`, [
        input.title, input.category, input.symptoms, input.resolution, input.audience ?? "internal",
        input.sourceTicketId ?? null, actor, timestamp, actor, timestamp,
      ]);
      const article = await getById(id, tx);
      if (linkSource) await linkInTransaction(tx, input.sourceTicketId, article, actor, timestamp);
      return getById(id, tx);
    });
  }

  /** Changes some fields; each saved change bumps the version number. */
  async function update(id, changes, actor) {
    return db.transaction(async (tx) => {
      await tx.get(`SELECT id FROM kb_articles WHERE id = ?${tx.forUpdate}`, [id]);
      const article = await requireArticle(id, tx);
      const fields = ["title", "category", "symptoms", "resolution", "audience"].filter(
        (f) => changes[f] !== undefined && changes[f] !== article[f]
      );
      if (!fields.length) return article;
      await tx.run(`
        UPDATE kb_articles SET ${fields.map((f) => `${f} = ?`).join(", ")},
          version = version + 1, updated_by = ?, updated_at = ?
        WHERE id = ?`, [...fields.map((f) => changes[f]), actor, now().toISOString(), id]);
      return getById(id, tx);
    });
  }

  async function setStatus(id, status, actor) {
    return db.transaction(async (tx) => {
      await tx.get(`SELECT id FROM kb_articles WHERE id = ?${tx.forUpdate}`, [id]);
      const article = await requireArticle(id, tx);
      if (article.status === status) return article;
      await tx.run("UPDATE kb_articles SET status = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?",
        [status, actor, now().toISOString(), id]);
      return getById(id, tx);
    });
  }

  /** Articles linked to a ticket, in the order they were linked. Requesters pass audience: "public". */
  async function forTicket(ticketId, { audience } = {}, q = db) {
    const rows = await q.all(`
      SELECT a.*, ta.linked_by, ta.linked_at,
        (SELECT COUNT(*) FROM ticket_articles x WHERE x.article_id = a.id) AS link_count
      FROM ticket_articles ta JOIN kb_articles a ON a.id = ta.article_id
      WHERE ta.ticket_id = ? ${audience ? "AND a.audience = ?" : ""}
      ORDER BY ta.linked_at, a.id`, audience ? [ticketId, audience] : [ticketId]);
    return rows.map((row) => ({ ...toArticle(row), linkedBy: row.linked_by, linkedAt: row.linked_at }));
  }

  async function link(ticketId, articleId, actor) {
    return db.transaction(async (tx) => {
      if ((await lockedTicketStatus(tx, ticketId)) === "Closed") throw new TicketError("Closed tickets cannot be changed.", 409);
      const article = await requireArticle(articleId, tx);
      if (article.status === "archived") {
        throw new TicketError("This article is archived. Restore it or link a current article.", 409);
      }
      const existing = await tx.get("SELECT 1 AS linked FROM ticket_articles WHERE ticket_id = ? AND article_id = ?", [ticketId, articleId]);
      if (existing) throw new TicketError("This article is already linked to the ticket.", 409);
      await linkInTransaction(tx, ticketId, article, actor, now().toISOString());
      return (await forTicket(ticketId, {}, tx)).find((a) => a.id === articleId);
    });
  }

  async function unlink(ticketId, articleId, actor) {
    await db.transaction(async (tx) => {
      if ((await lockedTicketStatus(tx, ticketId)) === "Closed") throw new TicketError("Closed tickets cannot be changed.", 409);
      const article = await requireArticle(articleId, tx);
      const { changes } = await tx.run("DELETE FROM ticket_articles WHERE ticket_id = ? AND article_id = ?", [ticketId, articleId]);
      if (!changes) throw new TicketError("This article is not linked to the ticket.", 404);
      const timestamp = now().toISOString();
      await addEvent(tx, ticketId, "article_unlinked", String(article.id), article.title, actor, timestamp, article.audience);
      await tx.run("UPDATE tickets SET updated_at = ? WHERE id = ?", [timestamp, ticketId]);
    });
  }

  return { create, update, setStatus, getById, requireArticle, list, forTicket, link, unlink };
}
