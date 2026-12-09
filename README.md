# Service Desk Ticketing System

**Live demo:** https://service-desk-ticketing-system.onrender.com  
<sub>Free hosting: the first visit after a quiet period can take about a minute to wake up. Demo data resets on restart.</sub>

[![CI](https://github.com/bharathgopalswamy/service-desk-ticketing-system/actions/workflows/ci.yml/badge.svg)](https://github.com/bharathgopalswamy/service-desk-ticketing-system/actions/workflows/ci.yml)

An IT service desk backend modelled on how internal support teams handle incidents: tickets get a priority from **impact × urgency**, carry **SLA deadlines**, move through a controlled **status workflow**, and keep a full **audit trail**. A reporting endpoint gives the numbers a support lead reviews each week.

> Status: **v0.3 in progress** — SLA clock pauses while On Hold ✅, sign-in with requester / agent / team lead roles ✅, business-hours SLA next. REST API, React dashboard, demo data, 100 automated tests + 7 browser tests, Docker. Portfolio project with fictional data.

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

| Phone (390 px): sidebar becomes a top bar, queue scrolls inside its box | New ticket (staff raise tickets for someone else) |
|---|---|
| <img src="docs/screenshots/mobile-queue.png" alt="Queue on a phone" width="300"> | ![New ticket](docs/screenshots/new-ticket.png) |

## Features

- **ITIL-style priority matrix** — impact (High/Medium/Low) × urgency → P1–P4
- **SLA targets** per priority (response and resolution), with breach detection
- **Status workflow** — New → Assigned → In Progress ⇄ On Hold → Resolved → Closed (resolved tickets can be reopened); invalid moves return `409`
- **Resolution notes required** before a ticket can be resolved
- **SLA clock pauses while On Hold** — waiting on the requester, a vendor or another team doesn't count against the resolution SLA. A hold needs a reason; when work restarts, the deadline moves later by exactly the time on hold, and both moments are written to the audit trail. A ticket that breached before the hold stays breached. Older databases are upgraded on start-up by replaying past holds from the audit trail
- **Sign-in and roles** — requester, agent and team lead accounts (see [Roles](#roles)). Passwords are stored as salted scrypt hashes; sessions are random tokens in an `HttpOnly`, `SameSite=Lax` cookie (only a SHA-256 hash of the token is stored) and end after 8 hours; 5 failed sign-ins lock a username for 15 minutes; a wrong username and a wrong password get the same answer. The server enforces every rule; the dashboard only shows the actions the server says this user has
- **Audit trail** — every creation, assignment, status change and comment is recorded with actor and time
- **Reporting** — totals, open and on-hold tickets, SLA breaches (on-hold tickets judged at the moment the hold started), total time on hold, SLA compliance %, average resolution time, and counts by status, priority and category, all in SQL
- **Input validation** with Zod; parameterised SQL queries only
- **Dashboard (React)** — sign-in page, queue sorted by priority with a live SLA countdown (on track / at risk / breached / paused), ticket detail with audit trail and only the allowed actions, create form with a live priority preview, a reports page, and an "Assigned to me" filter. Works at phone width (390 px) with no sideways page scroll

## Roles

| | Requester | Agent | Team lead |
|---|---|---|---|
| Raise a ticket | ✅ always in their own name | ✅ for anyone (e.g. a phone call) | ✅ for anyone |
| See tickets | Only their own (anyone else's is "not found") | All | All |
| Reply / add a work note | ✅ on their own tickets | ✅ | ✅ |
| Assign | — | Only to themselves, and only an unassigned ticket | Anyone, any time (reassign) |
| Change status | — | Only tickets assigned to them | Any ticket |
| Reports | — | ✅ | ✅ |

Tickets can only be assigned to active agent or lead accounts, so there are no typos in the queue. Every action is recorded in the audit trail under the signed-in username.

**Demo accounts** (fictional, created when `SEED_DEMO=true`; password `demo1234`): `taylor.reid` (requester), `priya.n`, `marcus.l`, `jordan.k` (agents), `team.lead` (team lead). The sign-in page lists them only in demo mode.

## SLA targets

| Priority | First response | Resolution |
|---|---|---|
| P1 | 30 min | 4 h |
| P2 | 2 h | 8 h |
| P3 | 8 h | 24 h |
| P4 | 24 h | 72 h |

**On Hold:** the resolution clock stops while a ticket is On Hold and restarts when it goes back to In Progress. Example: a P2 ticket (8 h) put on hold after 2 h with 6 h left, and left on hold overnight for 10 h, comes back with 6 h left; its deadline has moved 10 h later. The response SLA isn't affected, because a ticket can only go on hold after work has started. The clock still runs 24/7 otherwise; business hours are a later v0.3 item.

## Tech stack

Node.js 22 · Express 5 · SQLite (`node:sqlite`) · Zod · `node:crypto` (scrypt, sessions) · React 19 · Vite · Vitest · React Testing Library · Supertest · Playwright · ESLint · Docker · GitHub Actions

## Run it

**Docker (one command):**

```bash
docker compose up --build
# open http://localhost:4000 — demo tickets and demo accounts are loaded on first start
```

**Local development** (Node.js 22.5+):

```bash
npm install
npm run seed       # optional: load demo tickets and demo accounts (password demo1234)
npm run dev        # API on :4000, dashboard on http://localhost:5173
npm test           # 100 tests (server + client)
npm run test:e2e   # 7 browser tests (Playwright, Chromium); see e2e/README.md
npm run lint
```

**Without demo data**, create the first account from the command line (the password is asked for, so it never appears in the command):

```bash
npm run create-user -- --username sam.o --name "Sam Okafor" --email sam@example.org --role lead
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Health check (public) |
| GET | `/api/meta` | Allowed categories, impacts, urgencies, statuses, priorities (public) |
| POST | `/api/auth/login` | Sign in `{ username, password }` → session cookie (401 wrong details, 429 after 5 failures) |
| POST | `/api/auth/logout` | Sign out (204) |
| GET | `/api/auth/me` | The signed-in user, or `{ user: null }` |
| GET | `/api/auth/demo` | Demo accounts (empty unless demo mode) |
| GET | `/api/agents` | Active agents and leads, for assigning (staff) |
| POST | `/api/tickets` | Create a ticket (`requesterEmail` required for staff, ignored for requesters) |
| GET | `/api/tickets?status=&priority=&assignee=` | List (highest priority, then oldest first); requesters get only their own |
| GET | `/api/tickets/:id` | Ticket details incl. allowed next statuses and this user's `permissions` |
| GET | `/api/tickets/:id/history` | Audit trail |
| PATCH | `/api/tickets/:id/assignee` | Assign (New → Assigned); agents only to themselves |
| PATCH | `/api/tickets/:id/status` | Change status (assigned agent or lead; `note` required for Resolved and On Hold; On Hold pauses the resolution SLA) |
| POST | `/api/tickets/:id/comments` | Add a work note or reply |
| GET | `/api/reports/summary` | SLA and volume report (staff) |

Everything under `/api/tickets`, `/api/agents` and `/api/reports` needs a sign-in (401 otherwise). Not allowed → 403 with the reason; someone else's ticket → 404.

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
│   ├── pages/               # Sign-in, Queue, Ticket, New ticket, Reports
│   ├── components/Badges.jsx
│   ├── api.js               # REST client
│   └── sla.js               # SLA countdown state
└── tests/                   # React Testing Library + SLA unit tests
server/
├── src/
│   ├── domain/              # sla.js, workflow.js, permissions.js (pure business rules)
│   ├── auth.js              # Passwords, sessions, sign-in throttle
│   ├── createUser.js        # `npm run create-user`
│   ├── db.js                # Schema + upgrade of older databases
│   ├── ticketRepository.js  # Ticket queries + rules + audit events
│   ├── reports.js           # Reporting SQL
│   ├── seed.js              # Fictional demo data
│   ├── app.js               # Routes, validation, errors, static files
│   └── index.js             # Entry point
└── tests/
e2e/                         # Playwright browser tests (see e2e/README.md)
```

## Roadmap

- [x] v0.1 — API, SLA rules, workflow, audit trail, reporting
- [x] v0.2 — React agent dashboard, demo data, Docker, architecture docs
- [ ] v0.3 — ✅ SLA clock pauses while On Hold · ✅ sign-in and roles (requester / agent / lead) · ⬜ business-hours SLA
- [ ] v0.4 — Knowledge-base articles linked to resolutions; CSV export and a Power BI report; PostgreSQL option

## Development log

See [DEVLOG.md](DEVLOG.md).

## How this was built

Built with AI pair-programming (Claude Code). I defined the requirements and domain rules (ITIL priority matrix, SLA targets, ticket workflow), reviewed every change through pull requests, and can explain the design decisions documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The [DEVLOG](DEVLOG.md) records what changed and why at each step.

## Author

Bharath Gopalsamy — [LinkedIn](https://www.linkedin.com/in/bharathgopalsamy) · [Portfolio](https://bharathgopalsamy.vercel.app)
