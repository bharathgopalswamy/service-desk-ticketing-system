/**
 * Who may do what. Pure functions, so every rule is easy to test and the
 * API and the dashboard can't disagree: the server computes `permissions`
 * for each ticket and the dashboard only shows those actions.
 *
 *   requester  raises tickets, sees and replies to their own tickets only
 *   agent      works the whole queue; can take an unassigned ticket and
 *              change the status of tickets assigned to them
 *   lead       everything an agent can, plus assign to anyone, change any
 *              ticket's status and see reports
 *
 * Notes on a ticket are either public replies (the requester sees them) or
 * internal work notes (staff only). Requesters only ever write public replies.
 *
 * Agents can see reports too: a desk shares its SLA numbers.
 */

export const ROLES = ["requester", "agent", "lead"];

export function isStaff(user) {
  return user?.role === "agent" || user?.role === "lead";
}

const sameEmail = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

export function canViewTicket(user, ticket) {
  if (!user || !ticket) return false;
  return isStaff(user) || sameEmail(user.email, ticket.requesterEmail);
}

export function canViewReports(user) {
  return isStaff(user);
}

/** Requesters reply to their own tickets; staff add work notes to any ticket. */
export function canComment(user, ticket) {
  return canViewTicket(user, ticket);
}

export const NOTE_VISIBILITIES = ["internal", "public"];

/**
 * Which kinds of note this user may add to this ticket. Staff: internal work
 * notes and public replies; requesters: public replies only. The first entry
 * is the default, so staff notes are internal unless they choose otherwise
 * (forgetting to pick is then harmless).
 */
export function noteVisibilities(user, ticket) {
  if (!canComment(user, ticket)) return [];
  return isStaff(user) ? ["internal", "public"] : ["public"];
}

/** Returns null if this user may add a note with this visibility, otherwise the reason. */
export function noteDenied(user, ticket, visibility) {
  if (noteVisibilities(user, ticket).includes(visibility)) return null;
  return "Only service desk staff can add internal notes.";
}

/** Internal notes are for staff; everything else on the timeline is shown to whoever can see the ticket. */
export function canViewEvent(user, event) {
  return event.visibility !== "internal" || isStaff(user);
}

function scopeIgnoringStatus(user, ticket) {
  if (!isStaff(user) || !ticket) return "none";
  if (user.role === "lead") return "any";
  return !ticket.assignee || ticket.assignee === user.username ? "self" : "none";
}

/**
 * Assignment scope shown to the user: "any" (lead), "self" (agent taking an
 * unassigned ticket or one already theirs), or "none". Closed tickets can't
 * be assigned by anyone (the API answers 409 for that, as before).
 */
export function assignScope(user, ticket) {
  return ticket?.status === "Closed" ? "none" : scopeIgnoringStatus(user, ticket);
}

/** Returns null if this user may assign the ticket to `assignee`, otherwise the reason. */
export function assignDenied(user, ticket, assignee) {
  const scope = scopeIgnoringStatus(user, ticket);
  if (scope === "any") return null;
  if (scope === "self" && assignee === user.username) return null;
  if (!isStaff(user)) return "Only service desk staff can assign tickets.";
  if (scope === "self") return "Agents can only assign tickets to themselves. Ask a team lead to assign someone else.";
  return `This ticket is assigned to ${ticket.assignee}. Only a team lead can reassign it.`;
}

/** Leads can move any ticket; agents only the tickets assigned to them. */
export function canChangeStatus(user, ticket) {
  if (!isStaff(user) || !ticket) return false;
  return user.role === "lead" || ticket.assignee === user.username;
}

export function statusDenied(user, ticket) {
  if (canChangeStatus(user, ticket)) return null;
  if (!isStaff(user)) return "Only service desk staff can change a ticket's status.";
  return ticket.assignee
    ? `Only ${ticket.assignee} (the assigned agent) or a team lead can change this ticket's status.`
    : "Assign the ticket to yourself before changing its status.";
}

/** What the current user can do with this ticket (sent with every ticket). */
export function ticketPermissions(user, ticket) {
  return {
    assign: assignScope(user, ticket),
    changeStatus: canChangeStatus(user, ticket),
    comment: canComment(user, ticket),
    noteVisibilities: noteVisibilities(user, ticket),
    linkArticles: canLinkArticles(user, ticket),
  };
}

// ---- Knowledge base -----------------------------------------------------------
//
// Articles are written by staff. Each one is either for everyone ("public":
// requesters can read it and see it suggested while raising a ticket) or for
// staff only ("internal": e.g. steps that need admin rights). New articles
// are internal unless the author chooses otherwise, like internal notes.
// Team leads archive articles that are out of date; archived articles stay
// on the tickets they were linked to but are no longer suggested.

export const ARTICLE_AUDIENCES = ["internal", "public"];
export const ARTICLE_STATUSES = ["published", "archived"];

export function canViewArticle(user, article) {
  if (!user || !article) return false;
  if (isStaff(user)) return true;
  return article.audience === "public" && article.status === "published";
}

export function canEditArticle(user) {
  return isStaff(user);
}

export function canArchiveArticle(user) {
  return user?.role === "lead";
}

/** Staff link articles to any ticket that isn't Closed (closed tickets can't be changed). */
export function canLinkArticles(user, ticket) {
  return isStaff(user) && !!ticket && ticket.status !== "Closed";
}

export function articlePermissions(user) {
  return { edit: canEditArticle(user), archive: canArchiveArticle(user) };
}
