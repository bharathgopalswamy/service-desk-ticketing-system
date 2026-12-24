import { databaseTarget, openDatabase } from "./db.js";
import { createTicketRepository } from "./ticketRepository.js";
import { createAuth } from "./auth.js";
import { createKnowledgeRepository } from "./knowledgeRepository.js";

/** Shared password for the fictional demo accounts (shown on the sign-in page in demo mode). */
export const DEMO_PASSWORD = "demo1234";

export const DEMO_USERS = [
  { username: "taylor.reid", displayName: "Taylor Reid", email: "taylor.reid@example.edu", role: "requester" },
  { username: "priya.n", displayName: "Priya Nair", email: "priya.n@example.edu", role: "agent" },
  { username: "marcus.l", displayName: "Marcus Lee", email: "marcus.l@example.edu", role: "agent" },
  { username: "jordan.k", displayName: "Jordan Kim", email: "jordan.k@example.edu", role: "agent" },
  { username: "team.lead", displayName: "Sam Okafor", email: "team.lead@example.edu", role: "lead" },
];

/**
 * Loads realistic demo tickets so the dashboard and reports have
 * something to show. All people and data are fictional.
 *
 * Each ticket is created at a point in the past (hoursAgo) and then
 * walked through its lifecycle using the same rules the API enforces,
 * so the audit trail and SLA numbers are consistent.
 */
const DEMO_TICKETS = [
  {
    hoursAgo: 3, impact: "High", urgency: "High", category: "Network",
    title: "Wi-Fi down across the Registrar's Office",
    description: "No staff on the second floor can connect to the wireless network since 9 a.m.",
    requesterEmail: "taylor.reid@example.edu",
    steps: [["assign", "priya.n", 0.1], ["status", "In Progress", 0.3]],
  },
  {
    hoursAgo: 30, impact: "Medium", urgency: "High", category: "Access",
    title: "New hire cannot log in to the student information system",
    description: "Account was created yesterday but login fails with 'user not provisioned'.",
    requesterEmail: "hr.onboarding@example.edu",
    steps: [["assign", "marcus.l", 1], ["status", "In Progress", 2],
            ["internal", "Role mapping missing in the identity system; raised with IAM team (their ref IAM-2291).", 3],
            ["status", "On Hold", 3.5, "Waiting for the IAM team to add the missing role mapping."]],
  },
  {
    hoursAgo: 26, impact: "Medium", urgency: "Medium", category: "Software",
    title: "Excel crashes when opening the monthly enrolment report",
    description: "The macro-enabled workbook crashes Excel on two machines in Finance.",
    requesterEmail: "finance.team@example.edu",
    steps: [["assign", "priya.n", 2], ["status", "In Progress", 4],
            ["status", "On Hold", 4.5, "Waiting for Finance to send a copy of the workbook."],
            ["status", "In Progress", 7],
            ["status", "Resolved", 9, "Repaired Office install and disabled a conflicting add-in."]],
  },
  {
    hoursAgo: 50, impact: "Low", urgency: "Low", category: "Hardware",
    title: "Request: second monitor for reception desk",
    description: "Front desk would like a second monitor to view the booking calendar.",
    requesterEmail: "reception@example.edu",
    steps: [["assign", "jordan.k", 6], ["status", "In Progress", 20],
            ["status", "Resolved", 40, "Monitor installed and configured."], ["status", "Closed", 44]],
  },
  {
    hoursAgo: 14, impact: "High", urgency: "Medium", category: "Email",
    title: "Shared admissions mailbox not receiving external email",
    description: "Applicants report bounce-backs when emailing the admissions address.",
    requesterEmail: "taylor.reid@example.edu",
    steps: [["assign", "marcus.l", 0.5], ["status", "In Progress", 1],
            ["internal", "Message trace shows external mail rejected by the 'Block auto-forward' transport rule.", 1.5],
            ["reply", "Could you forward one of the bounce-back messages an applicant received? It shows which rule rejected it.", 2],
            ["requester-reply", "Forwarded two bounce-backs from this morning.", 3],
            ["status", "Resolved", 10, "Mail-flow rule was blocking external senders; rule corrected."]],
  },
  {
    hoursAgo: 2, impact: "Low", urgency: "Medium", category: "Software",
    title: "Request to install Power BI Desktop",
    description: "Analyst needs Power BI Desktop for the new reporting project.",
    requesterEmail: "analytics@example.edu",
    steps: [],
  },
  {
    hoursAgo: 40, impact: "Medium", urgency: "Medium", category: "Hardware",
    title: "Printer jams on every second page in Library",
    description: "Library public printer jams frequently; students waiting.",
    requesterEmail: "library.desk@example.edu",
    steps: [["assign", "jordan.k", 5], ["status", "In Progress", 30]],
  },
  {
    hoursAgo: 8, impact: "Medium", urgency: "Low", category: "Access",
    title: "Shared drive permission for new project folder",
    description: "Team needs read/write access to the Strategic Planning folder.",
    requesterEmail: "taylor.reid@example.edu",
    steps: [["assign", "priya.n", 1]],
  },
];

/**
 * Demo knowledge base: fictional how-to articles. `linkedTo` names demo
 * tickets (by title) the article was used on; `source` is the ticket it was
 * written from. One article is archived to show what that looks like.
 */
export const DEMO_ARTICLES = [
  {
    title: "Laptop can't see or join the office Wi-Fi",
    category: "Network", audience: "public", author: "priya.n", daysAgo: 60,
    symptoms: "The office wireless network is missing from the list, or the laptop connects and then drops. Other people nearby are online.",
    resolution: "1. Turn Wi-Fi off and on again, or switch flight mode on and off.\n2. Forget the office network and join it again with your campus username and password.\n3. Restart the laptop.\n4. Still not working? Raise a ticket with the room number and the time it started. If nobody on your floor can connect, choose High impact.",
  },
  {
    title: "Excel crashes when opening a macro-enabled workbook",
    category: "Software", audience: "internal", author: "priya.n", daysAgo: 0.6,
    source: "Excel crashes when opening the monthly enrolment report",
    linkedTo: ["Excel crashes when opening the monthly enrolment report"],
    symptoms: "Excel closes or stops responding as soon as a .xlsm workbook opens, on some machines but not others.",
    resolution: "1. Start Excel in safe mode (hold Ctrl while opening it). If the workbook opens, an add-in is the cause.\n2. File > Options > Add-ins > COM Add-ins: untick add-ins one at a time to find the conflicting one.\n3. Run an Office Quick Repair from Apps & features.\n4. Note the add-in name in the ticket so the desktop team can remove it from the image.",
  },
  {
    title: "Shared mailbox rejects email from outside the university",
    category: "Email", audience: "internal", author: "marcus.l", daysAgo: 0.1,
    source: "Shared admissions mailbox not receiving external email",
    linkedTo: ["Shared admissions mailbox not receiving external email"],
    symptoms: "External senders get a bounce-back when they email a shared mailbox; email from staff arrives normally.",
    resolution: "1. Ask the requester to forward a bounce-back message: it names the rule that rejected the email.\n2. Run a message trace for one external sender in the mail admin centre.\n3. Check the transport (mail-flow) rules that apply to the mailbox, especially rules that block auto-forwarding or external senders.\n4. Correct the rule scope, send a test message from an outside account, and record the rule name in the ticket.",
  },
  {
    title: "Request access to a shared drive folder",
    category: "Access", audience: "public", author: "jordan.k", daysAgo: 45,
    linkedTo: ["Shared drive permission for new project folder"],
    symptoms: "You need to open or save files in a shared drive folder and get 'access denied', or you can't see the folder.",
    resolution: "Raise a ticket with:\n- the full folder path (for example S:\\Planning\\2027)\n- read only or read/write\n- the names of everyone who needs access\n- your manager's approval (reply-all to their email is fine).\nAccess is granted to a group, not to individuals, so future team members can be added quickly.",
  },
  {
    title: "Printer jams again and again",
    category: "Hardware", audience: "public", author: "jordan.k", daysAgo: 30,
    symptoms: "A printer jams every few pages or shows a paper jam when no paper is stuck.",
    resolution: "1. Open every tray and door and remove any torn paper.\n2. Load paper from a new pack, fanned, below the fill line.\n3. Use the paper type the tray is set for (not card or labels in the main tray).\n4. If it still jams, raise a ticket with the printer's asset tag: worn rollers need a technician.",
  },
  {
    title: "New account says 'user not provisioned'",
    category: "Access", audience: "internal", author: "marcus.l", daysAgo: 20,
    symptoms: "A new staff member's sign-in fails with 'user not provisioned' even though the account exists.",
    resolution: "1. Check the account in the identity system: it needs a role mapping for each application.\n2. If the mapping is missing, raise it with the IAM team and put the ticket On Hold with their reference.\n3. When IAM confirms, ask the user to sign out everywhere and sign in again.",
  },
  {
    title: "Install the old VPN client (version 3)",
    category: "Network", audience: "public", author: "priya.n", daysAgo: 400, archived: true,
    symptoms: "Working from home and the VPN client asks you to install version 3.",
    resolution: "Replaced by the new remote access service. Kept for old tickets that link to it.",
  },
];

/**
 * Loads the demo articles and links them to demo tickets that exist (matched
 * by title). Separate from seed(), so a demo database created before the
 * knowledge base existed gets articles too. Returns how many were created.
 */
export async function seedKnowledge(db, { now = new Date() } = {}) {
  let clock = now;
  const kb = createKnowledgeRepository(db, { now: () => clock });
  const ticketFor = (title) =>
    db.get(`SELECT id, status, assignee, updated_at AS "updatedAt" FROM tickets WHERE title = ? ORDER BY id LIMIT 1`, [title]);

  for (const a of DEMO_ARTICLES) {
    const writtenAt = new Date(now.getTime() - a.daysAgo * 24 * 3600_000);
    clock = writtenAt;
    const source = a.source ? await ticketFor(a.source) : null;
    const article = await kb.create({ ...a, sourceTicketId: source?.id }, a.author);
    for (const title of a.linkedTo ?? []) {
      const ticket = await ticketFor(title);
      if (!ticket || ticket.id === source?.id || ticket.status === "Closed") continue;
      // Linked by the ticket's agent, shortly after its last change (never in the future).
      const linkAt = Math.max(writtenAt.getTime(), Date.parse(ticket.updatedAt) + 10 * 60_000);
      clock = new Date(Math.min(now.getTime(), linkAt));
      await kb.link(ticket.id, article.id, ticket.assignee ?? a.author);
    }
    if (a.archived) {
      clock = new Date(now.getTime() - 30 * 24 * 3600_000);
      await kb.setStatus(article.id, "archived", "team.lead");
    }
  }
  return DEMO_ARTICLES.length;
}

/** Creates the demo accounts (async: passwords are hashed). Returns how many. */
export async function seedUsers(db, { cost } = {}) {
  const auth = createAuth(db);
  for (const user of DEMO_USERS) await auth.createUser({ ...user, password: DEMO_PASSWORD }, { cost });
  return DEMO_USERS.length;
}

export async function seed(db, { now = new Date() } = {}) {
  let clock = now;
  const repo = createTicketRepository(db, { now: () => clock });

  for (const t of DEMO_TICKETS) {
    const createdAt = new Date(now.getTime() - t.hoursAgo * 3600_000);
    clock = createdAt;
    // The requester raised it (Taylor has a demo account; the others are shared mailboxes).
    const requester = DEMO_USERS.find((u) => u.email === t.requesterEmail);
    const ticket = await repo.create(t, requester?.username ?? t.requesterEmail);

    let assignee = null;
    for (const [kind, value, afterHours, note] of t.steps) {
      clock = new Date(createdAt.getTime() + afterHours * 3600_000);
      // The lead assigns; after that the assigned agent does the work.
      const actor = assignee ?? "team.lead";
      if (kind === "assign") {
        await repo.assign(ticket.id, value, "team.lead");
        assignee = value;
      }
      if (kind === "status") await repo.changeStatus(ticket.id, value, actor, note);
      // Notes: staff work notes (internal), staff replies the requester sees,
      // and replies from the requester.
      if (kind === "internal") await repo.addComment(ticket.id, value, actor, "internal");
      if (kind === "reply") await repo.addComment(ticket.id, value, actor, "public");
      if (kind === "requester-reply") await repo.addComment(ticket.id, value, requester?.username ?? t.requesterEmail, "public");
    }
  }
  return DEMO_TICKETS.length;
}

// Run directly: `npm run seed` (SQLite file, or PostgreSQL when DATABASE_URL is set).
// Replaces everything in the database with the demo data.
if (import.meta.url === `file://${process.argv[1]}`) {
  const db = await openDatabase(databaseTarget());
  await db.exec("DELETE FROM ticket_articles; DELETE FROM kb_articles; DELETE FROM ticket_events; DELETE FROM tickets; DELETE FROM sessions; DELETE FROM users;");
  const tickets = await seed(db);
  const articles = await seedKnowledge(db);
  console.log(`Seeded ${tickets} demo tickets, ${articles} knowledge articles and ${await seedUsers(db)} demo accounts (password ${DEMO_PASSWORD}).`);
  await db.close();
}
