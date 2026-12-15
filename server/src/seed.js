import { openDatabase } from "./db.js";
import { createTicketRepository } from "./ticketRepository.js";
import { createAuth } from "./auth.js";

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

/** Creates the demo accounts (async: passwords are hashed). Returns how many. */
export async function seedUsers(db, { cost } = {}) {
  const auth = createAuth(db);
  for (const user of DEMO_USERS) await auth.createUser({ ...user, password: DEMO_PASSWORD }, { cost });
  return DEMO_USERS.length;
}

export function seed(db, { now = new Date() } = {}) {
  let clock = now;
  const repo = createTicketRepository(db, { now: () => clock });

  for (const t of DEMO_TICKETS) {
    const createdAt = new Date(now.getTime() - t.hoursAgo * 3600_000);
    clock = createdAt;
    // The requester raised it (Taylor has a demo account; the others are shared mailboxes).
    const requester = DEMO_USERS.find((u) => u.email === t.requesterEmail);
    const ticket = repo.create(t, requester?.username ?? t.requesterEmail);

    let assignee = null;
    for (const [kind, value, afterHours, note] of t.steps) {
      clock = new Date(createdAt.getTime() + afterHours * 3600_000);
      // The lead assigns; after that the assigned agent does the work.
      const actor = assignee ?? "team.lead";
      if (kind === "assign") {
        repo.assign(ticket.id, value, "team.lead");
        assignee = value;
      }
      if (kind === "status") repo.changeStatus(ticket.id, value, actor, note);
      // Notes: staff work notes (internal), staff replies the requester sees,
      // and replies from the requester.
      if (kind === "internal") repo.addComment(ticket.id, value, actor, "internal");
      if (kind === "reply") repo.addComment(ticket.id, value, actor, "public");
      if (kind === "requester-reply") repo.addComment(ticket.id, value, requester?.username ?? t.requesterEmail, "public");
    }
  }
  return DEMO_TICKETS.length;
}

// Run directly: `npm run seed`
if (import.meta.url === `file://${process.argv[1]}`) {
  const db = openDatabase(process.env.DATABASE_FILE || "service-desk.db");
  db.exec("DELETE FROM ticket_events; DELETE FROM tickets; DELETE FROM sessions; DELETE FROM users;");
  console.log(`Seeded ${seed(db)} demo tickets and ${await seedUsers(db)} demo accounts (password ${DEMO_PASSWORD}).`);
}
