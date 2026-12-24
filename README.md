# Service Desk Ticketing System

**Live demo:** https://service-desk-ticketing-system.onrender.com  
<sub>Free hosting: the first visit after a quiet period can take about a minute to wake up. Demo data resets on restart.</sub>

[![CI](https://github.com/bharathgopalswamy/service-desk-ticketing-system/actions/workflows/ci.yml/badge.svg)](https://github.com/bharathgopalswamy/service-desk-ticketing-system/actions/workflows/ci.yml)

An IT service desk backend modelled on how internal support teams handle incidents: tickets get a priority from **impact × urgency**, carry **SLA deadlines**, move through a controlled **status workflow**, and keep a full **audit trail**. A reporting endpoint gives the numbers a support lead reviews each week.

> Status: **v0.4** — v0.3 done (SLA pause on hold, sign-in and roles, business-hours SLA clock); v0.4: CSV export for Power BI / Excel ✅, internal notes vs public replies ✅, knowledge base ✅, PostgreSQL option ✅. REST API, React dashboard, demo data, 234 automated tests + 15 browser tests (server and browser tests also run on PostgreSQL in CI), Docker. Portfolio project with fictional data.

![Ticket queue](docs/screenshots/queue.png)

## Why this project

It demonstrates the day-to-day logic of IT support and application support work — triage, prioritisation, SLA tracking, ticket lifecycle, access control and reporting — implemented as a tested, documented application.

## Screens

| Sign-in (demo accounts listed in demo mode) | A requester sees only their own tickets |
|---|---|
| ![Sign-in page](docs/screenshots/login.png) | ![Requester's tickets](docs/screenshots/requester-my-tickets.png) |

| Requester view of a ticket: reply only | Agent on a colleague's ticket: no status buttons, and why |
|---|---|
| ![Requester ticket view](docs/screenshots/requester-ticket.png) | ![Agent viewing a colleague's ticket](docs/screenshots/agent-colleague-ticket.png) |

| Agent working their own ticket | Service desk report (staff only) |
|---|---|
| ![Ticket detail](docs/screenshots/ticket-detail.png) | ![Reports](docs/screenshots/reports.png) |

| On hold, seen by a team lead (assign drop-down, SLA clock paused) | After a hold: deadline moved, recorded in the audit trail |
|---|---|
| ![Ticket on hold](docs/screenshots/ticket-on-hold.png) | ![Ticket resumed after a hold](docs/screenshots/ticket-hold-history.png) |

| Queue after closing time: P2–P4 count business hours, P1 runs 24×7 | Ticket page: which hours count, and when the clock restarts |
|---|---|
| ![Queue outside business hours](docs/screenshots/queue.png) | ![Ticket on business hours](docs/screenshots/ticket-business-hours.png) |

| Agent: internal note (staff only, highlighted) or a reply the requester sees | The requester's view of the same ticket: replies only |
|---|---|
| ![Internal note and reply](docs/screenshots/ticket-internal-note.png) | ![Requester sees replies only](docs/screenshots/requester-replies.png) |

| Reports page: CSV exports for Power BI / Excel, with an optional date range | |
|---|---|
| ![Export data card](docs/screenshots/reports-export.png) | See [docs/POWER_BI.md](docs/POWER_BI.md) for the data model and DAX measures |

| Knowledge base: search, category filter, who can read each article | Agent on a ticket: suggested article and why it matched |
|---|---|
| ![Knowledge base list](docs/screenshots/kb-list.png) | ![Suggested article on a ticket](docs/screenshots/ticket-kb-suggestions.png) |

| Requester raising a ticket: matching public articles, with the steps | Writing an article from a resolved ticket (pre-filled, linked back) |
|---|---|
| ![Self-service suggestions on the New ticket form](docs/screenshots/new-ticket-kb.png) | ![Article written from a ticket](docs/screenshots/kb-write-from-ticket.png) |

| Article page (staff-only article, version and source ticket) | Reports: resolved tickets with an article, most-used articles |
|---|---|
| ![Knowledge article](docs/screenshots/kb-article.png) | ![Knowledge base report](docs/screenshots/reports-kb.png) |

| Phone (390 px): knowledge base for a requester | |
|---|---|
| <img src="docs/screenshots/mobile-kb.png" alt="Knowledge base on a phone" width="300"> | |

| Phone (390 px): sidebar becomes a top bar, queue scrolls inside its box | New ticket (staff raise tickets for someone else) |
|---|---|
| <img src="docs/screenshots/mobile-queue.png" alt="Queue on a phone" width="300"> | ![New ticket](docs/screenshots/new-ticket.png) |

## Features

- **ITIL-style priority matrix** — impact (High/Medium/Low) × urgency → P1–P4
- **SLA targets** per priority (response and resolution), with breach detection
- **Business-hours SLA clock** — P1 major incidents run 24×7; P2–P4 count only the desk's opening hours (Mon–Fri 08:00–17:00 Atlantic time, minus holidays), so a P3 raised at 16:30 on a Friday isn't late on Saturday. Daylight saving time is handled. Each ticket stores which calendar it was created under, so changing the policy never rewrites existing deadlines. The dashboard counts down in business hours and shows "outside hours" and when the clock restarts
- **Status workflow** — New → Assigned → In Progress ⇄ On Hold → Resolved → Closed (resolved tickets can be reopened); invalid moves return `409`
- **Resolution notes required** before a ticket can be resolved
- **SLA clock pauses while On Hold** — waiting on the requester, a vendor or another team doesn't count against the resolution SLA. A hold needs a reason; when work restarts, the deadline moves later by exactly the time on hold, and both moments are written to the audit trail. A ticket that breached before the hold stays breached. Older databases are upgraded on start-up by replaying past holds from the audit trail
- **Sign-in and roles** — requester, agent and team lead accounts (see [Roles](#roles)). Passwords are stored as salted scrypt hashes; sessions are random tokens in an `HttpOnly`, `SameSite=Lax` cookie (only a SHA-256 hash of the token is stored) and end after 8 hours; 5 failed sign-ins lock a username for 15 minutes; a wrong username and a wrong password get the same answer. The server enforces every rule; the dashboard only shows the actions the server says this user has
- **Internal notes vs public replies** — staff choose per note: an *internal note* (staff only, the default, highlighted "Staff only" in the timeline) or a *reply to requester*. Requesters can only write replies and never receive internal notes: the history query leaves them out for a requester, so the text never reaches their browser. Resolution notes and hold reasons are shown to the requester, so status buttons are disabled while text is typed as an internal note. Upgrading an older database makes existing staff notes internal ("when in doubt, hide")
- **Knowledge base linked to resolutions** — staff write articles (symptoms + steps) that are either *staff only* (the default) or for *everyone*. On a ticket, agents get up to three suggested articles with the words that matched, link the one they used (written to the audit trail), and can search for others. "Write an article from this ticket" starts from the ticket's description and resolution note and links the new article back. While a requester types a ticket title, matching public articles are shown with their steps, so a known problem can be fixed without raising a ticket. Requesters never receive staff-only articles (filtered in SQL; by id → 404), and a link to one stays off their timeline. Edits bump a version number; team leads archive out-of-date articles, which stay on old tickets but are no longer suggested. The Reports page shows the share of resolved tickets with an article and the most-used articles
- **Audit trail** — every creation, assignment, status change and comment is recorded with actor and time
- **Reporting** — totals, open and on-hold tickets, SLA breaches (on-hold tickets judged at the moment the hold started), total time on hold, SLA compliance %, average resolution time, and counts by status, priority and category, all in SQL
- **CSV export for Power BI / Excel** — two files that join on `ticket_id`: one row per ticket with every SLA result already worked out (response Met/Missed/Pending, resolution Met/Breached/On track/Paused, resolution hours, hours on hold, reopen count), and one row per audit event. Optional date range by the desk's local date. The SLA columns use the same functions as the API, so the export reconciles with the Reports page (checked by tests). No email addresses, descriptions or comment text are exported, requesters aren't named, and cells that look like spreadsheet formulas are neutralised. [docs/POWER_BI.md](docs/POWER_BI.md) has the column guide, data model and DAX measures
- **SQLite or PostgreSQL** — SQLite by default (one file, nothing to install); set `DATABASE_URL` and the same code runs on PostgreSQL, with `timestamptz` columns, `CHECK` constraints on every allowed value and an append-only audit table enforced by a trigger. Every change runs in a transaction that locks the ticket row (`SELECT … FOR UPDATE`), so two agents acting on the same ticket at the same moment can't both move it or lose each other's update. CI runs all server and browser tests on both databases. See [Two databases](docs/ARCHITECTURE.md#two-databases-sqlite-or-postgresql)
- **Input validation** with Zod; parameterised SQL queries only
- **Dashboard (React)** — sign-in page, queue sorted by priority with a live SLA countdown (on track / at risk / breached / paused), ticket detail with audit trail and only the allowed actions, create form with a live priority preview, a reports page, and an "Assigned to me" filter. Works at phone width (390 px) with no sideways page scroll

## Roles

| | Requester | Agent | Team lead |
|---|---|---|---|
| Raise a ticket | ✅ always in their own name | ✅ for anyone (e.g. a phone call) | ✅ for anyone |
| See tickets | Only their own (anyone else's is "not found") | All | All |
| Reply (requester sees it) | ✅ on their own tickets | ✅ | ✅ |
| Internal note (staff only) | — (never sees them either) | ✅ | ✅ |
| Assign | — | Only to themselves, and only an unassigned ticket | Anyone, any time (reassign) |
| Change status | — | Only tickets assigned to them | Any ticket |
| Reports | — | ✅ | ✅ |
| Knowledge base | Read public articles | Read all, write, edit, link to tickets | Same, plus archive / restore |

Tickets can only be assigned to active agent or lead accounts, so there are no typos in the queue. Every action is recorded in the audit trail under the signed-in username.

**Demo accounts** (fictional, created when `SEED_DEMO=true`; password `demo1234`): `taylor.reid` (requester), `priya.n`, `marcus.l`, `jordan.k` (agents), `team.lead` (team lead). The sign-in page lists them only in demo mode.

## SLA targets

| Priority | First response | Resolution |
|---|---|---|
| P1 | 30 min | 4 h |
| P2 | 2 h | 8 h |
| P3 | 8 h | 24 h |
| P4 | 24 h | 72 h |

**On Hold:** the resolution clock stops while a ticket is On Hold and restarts when it goes back to In Progress. Example: a P2 ticket (8 h) put on hold after 2 h with 6 h left, and left on hold overnight for 10 h, comes back with 6 h left; its deadline has moved 10 h later. The response SLA isn't affected, because a ticket can only go on hold after work has started. For business-hours tickets, only the business-hours part of a hold moves the deadline: a hold from Friday 16:00 to Monday 09:00 is 65 clock hours but 2 business hours.

**Business hours:** the hours above are counted on a calendar chosen by priority:

| Priority | Calendar | Example |
|---|---|---|
| P1 | 24×7 | A P1 raised Saturday 02:00 is due Saturday 06:00 |
| P2–P4 | Business hours: Mon–Fri 08:00–17:00, `America/Halifax`, closed on holidays | A P2 (8 h) raised Friday 15:00 is due Monday 14:00 (2 h Friday + 6 h Monday) |

The calendar is defined in [`shared/slaCalendar.js`](shared/slaCalendar.js) (`SERVICE_DESK_HOURS`); the holiday list is a demo list of public holidays commonly observed in Nova Scotia for 2026–2027, which an organisation would replace with its own closure days. The policy (which priority uses which calendar) is `DEFAULT_SLA_POLICY` in `server/src/domain/sla.js`. Tickets created before this feature keep the 24×7 deadlines they were given.

## Tech stack

Node.js 22 · Express 5 · SQLite (`node:sqlite`) or PostgreSQL 16 (`pg`) · Zod · `node:crypto` (scrypt, sessions) · React 19 · Vite · Vitest · React Testing Library · Supertest · Playwright · ESLint · Docker · GitHub Actions

## Run it

**Docker (one command):**

```bash
docker compose up --build
# open http://localhost:4000 — demo tickets and demo accounts are loaded on first start
```

**On PostgreSQL instead of SQLite** (starts a PostgreSQL 16 container too):

```bash
docker compose -f docker-compose.postgres.yml up --build
```

Without Docker, point the app at a PostgreSQL database (tested with PostgreSQL 16); the tables are created on first start:

```bash
export DATABASE_URL=postgres://user:password@localhost:5432/servicedesk
npm run seed && npm start      # seed and create-user use DATABASE_URL too
```

**Local development** (Node.js 22.5+):

```bash
npm install
npm run seed       # optional: load demo tickets and demo accounts (password demo1234)
npm run dev        # API on :4000, dashboard on http://localhost:5173
npm test           # 234 tests (server + client) on SQLite; 5 PostgreSQL-only tests are skipped
TEST_DATABASE_URL=postgres://user:password@localhost:5432/servicedesk_test npm run test:server
                   # all 182 server tests on PostgreSQL, each in its own schema (dropped afterwards)
npm run test:e2e   # 15 browser tests (Playwright, Chromium); see e2e/README.md
npm run lint
```

**Without demo data**, create the first account from the command line (the password is asked for, so it never appears in the command):

```bash
npm run create-user -- --username sam.o --name "Sam Okafor" --email sam@example.org --role lead
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Health check: runs a query; `{ status, database: "sqlite" \| "postgres" }` (public) |
| GET | `/api/meta` | Allowed categories, impacts, urgencies, statuses, priorities, and the SLA policy (targets, calendars, which priority uses which) (public) |
| POST | `/api/auth/login` | Sign in `{ username, password }` → session cookie (401 wrong details, 429 after 5 failures) |
| POST | `/api/auth/logout` | Sign out (204) |
| GET | `/api/auth/me` | The signed-in user, or `{ user: null }` |
| GET | `/api/auth/demo` | Demo accounts (empty unless demo mode) |
| GET | `/api/agents` | Active agents and leads, for assigning (staff) |
| POST | `/api/tickets` | Create a ticket (`requesterEmail` required for staff, ignored for requesters) |
| GET | `/api/tickets?status=&priority=&assignee=` | List (highest priority, then oldest first); requesters get only their own |
| GET | `/api/tickets/:id` | Ticket details incl. allowed next statuses and this user's `permissions` |
| GET | `/api/tickets/:id/history` | Audit trail (requesters get it without internal notes) |
| PATCH | `/api/tickets/:id/assignee` | Assign (New → Assigned); agents only to themselves |
| PATCH | `/api/tickets/:id/status` | Change status (assigned agent or lead; `note` required for Resolved and On Hold; On Hold pauses the resolution SLA) |
| POST | `/api/tickets/:id/comments` | Add a note `{ note, visibility? }`: `internal` (staff only; the default for staff) or `public` (a reply; always for requesters, `internal` → 403) |
| GET | `/api/kb/articles?q=&category=&limit=` | Search the knowledge base, best match first (`matched` lists the words found); requesters get public, current articles only; staff also get archived ones, last |
| GET | `/api/kb/articles/:id` | One article (staff-only or archived → 404 for requesters) |
| POST | `/api/kb/articles` | Write an article `{ title, category, symptoms, resolution, audience?, sourceTicketId? }` (staff); with `sourceTicketId` it is linked to that ticket |
| PATCH | `/api/kb/articles/:id` | Edit some fields (staff); bumps `version` |
| PATCH | `/api/kb/articles/:id/status` | `{ status: "archived" \| "published" }` (team lead) |
| GET | `/api/kb/suggestions?title=&description=&category=` | Articles matching a ticket still being written (requesters: public only) |
| GET | `/api/tickets/:id/articles` | Articles linked to a ticket (requesters: public only) |
| GET | `/api/tickets/:id/suggested-articles` | Up to 3 matching articles not yet linked, with `matched` words (staff) |
| POST | `/api/tickets/:id/articles` | Link `{ articleId }` (staff; 409 if already linked, archived, or the ticket is Closed) |
| DELETE | `/api/tickets/:id/articles/:articleId` | Remove a link (staff) |
| GET | `/api/reports/summary` | SLA and volume report, incl. knowledge base use (staff) |
| GET | `/api/exports/tickets.csv?from=&to=` | Tickets with SLA results as CSV (staff); `from`/`to` are optional local dates `YYYY-MM-DD` |
| GET | `/api/exports/ticket-events.csv?from=&to=` | Audit events of those tickets as CSV (staff) |

Everything under `/api/tickets`, `/api/kb`, `/api/agents`, `/api/reports` and `/api/exports` needs a sign-in (401 otherwise). Not allowed → 403 with the reason; someone else's ticket → 404.

Example (with the demo data loaded):

```bash
curl -c jar -H "Content-Type: application/json" -d '{"username":"priya.n","password":"demo1234"}' localhost:4000/api/auth/login
curl -b jar -X POST localhost:4000/api/tickets -H "Content-Type: application/json" -d '{
  "title": "Printer offline",
  "description": "Second floor printer shows offline for everyone.",
  "category": "Hardware",
  "requesterEmail": "user@example.com",
  "impact": "Medium",
  "urgency": "Medium"
}'
```

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the component diagram, data model, request flow, design decisions and testing strategy.

```text
client/
├── src/
│   ├── pages/               # Sign-in, Queue, Ticket, New ticket, Knowledge base, Reports
│   ├── components/          # Badges, knowledge-base badges and search helpers
│   ├── api.js               # REST client
│   ├── sla.js               # SLA countdown state
│   └── slaPolicy.js         # SLA calendars from the API (React context)
└── tests/                   # React Testing Library + SLA unit tests
server/
├── src/
│   ├── domain/              # sla.js, workflow.js, permissions.js, knowledge.js (pure business rules)
│   ├── auth.js              # Passwords, sessions, sign-in throttle
│   ├── createUser.js        # `npm run create-user`
│   ├── db.js                # Picks SQLite or PostgreSQL; the shared storage interface
│   ├── database/            # sqlite.js (schema, upgrades, queue) · postgres.js (schema, pool, types)
│   ├── ticketRepository.js  # Ticket queries + rules + audit events
│   ├── knowledgeRepository.js # Articles and ticket links
│   ├── reports.js           # Reporting SQL
│   ├── exports.js           # CSV exports for Power BI / Excel
│   ├── seed.js              # Fictional demo data
│   ├── app.js               # Routes, validation, errors, static files
│   └── index.js             # Entry point
└── tests/
shared/
└── slaCalendar.js           # 24×7 / business-hours calendars, used by API and dashboard
e2e/                         # Playwright browser tests (see e2e/README.md)
```

## Roadmap

- [x] v0.1 — API, SLA rules, workflow, audit trail, reporting
- [x] v0.2 — React agent dashboard, demo data, Docker, architecture docs
- [x] v0.3 — SLA clock pauses while On Hold · sign-in and roles (requester / agent / lead) · business-hours SLA clock
- [x] v0.4 — CSV export + documented Power BI model · internal notes vs public replies · knowledge-base articles linked to resolutions · PostgreSQL option
- [ ] Next ideas — numbered migrations for both databases; article links and note visibility in the CSV export; scheduled Power BI refresh from PostgreSQL

## Development log

See [DEVLOG.md](DEVLOG.md).

## How this was built

Built with AI pair-programming (Claude Code). I defined the requirements and domain rules (ITIL priority matrix, SLA targets, ticket workflow), reviewed every change through pull requests, and can explain the design decisions documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The [DEVLOG](DEVLOG.md) records what changed and why at each step.

## Author

Bharath Gopalsamy — [LinkedIn](https://www.linkedin.com/in/bharathgopalsamy) · [Portfolio](https://bharathgopalsamy.vercel.app)
