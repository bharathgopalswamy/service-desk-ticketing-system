# Architecture

## Overview

A single Node.js service exposes a REST API and serves a React single-page dashboard. Data lives in SQLite. Business rules (priority, SLA, workflow) are plain functions with no framework dependencies, so they are easy to test and to explain.

```mermaid
flowchart LR
  subgraph Browser
    UI[React dashboard<br/>Sign-in · Queue · Ticket · New · Reports]
  end
  subgraph Node["Node.js service (Express 5)"]
    S[Session lookup + CSRF check<br/>app.js · auth.js]
    R[Routes + Zod validation<br/>permission checks<br/>app.js]
    TR[Ticket repository<br/>ticketRepository.js]
    RP[Reports + CSV exports<br/>reports.js · exports.js]
    D[Domain rules<br/>sla.js · workflow.js · permissions.js]
  end
  DB[(SQLite<br/>tickets · ticket_events<br/>users · sessions)]

  UI -- "fetch /api/*  (HttpOnly session cookie)" --> S
  S --> R
  S --> DB
  R --> D
  R --> TR
  R --> RP
  TR --> D
  TR --> DB
  RP --> DB
```

In development, Vite serves the dashboard on port 5173 and proxies `/api` to the API on port 4000. In production (and in Docker), Express serves the built files from `client/dist`, so there is one process and one port.

## Layers

| Layer | Files | Responsibility |
|---|---|---|
| Domain | `server/src/domain/sla.js`, `workflow.js`, `permissions.js` | Priority matrix, SLA targets, breach logic, allowed status transitions, who may do what. Pure functions. |
| Auth | `server/src/auth.js` | Password hashing (scrypt), users, sessions, sign-in throttle, cookie parsing. |
| Data access | `server/src/ticketRepository.js`, `reports.js`, `exports.js`, `db.js` | All SQL. Parameterised queries only. Writes an audit event for every change. |
| HTTP | `server/src/app.js` | Session lookup, CSRF check, routes, Zod validation, permission checks, error handling (`TicketError` / `AuthError` → status code, everything else → generic 500). |
| UI | `client/src/` | Sign-in page and pages for queue, ticket detail, new ticket and reports. `api.js` wraps fetch and reports an ended session; `sla.js` computes countdown state. The pages show actions from each ticket's `permissions`. |

## Data model

```mermaid
erDiagram
  tickets ||--o{ ticket_events : "has"
  users ||--o{ sessions : "signed in as"
  users {
    int id PK
    text username "unique, case-insensitive"
    text display_name
    text email "unique; links a requester to their tickets"
    text role "requester | agent | lead"
    text password_hash "scrypt$N$salt$hash"
    int active "0 = can't sign in, sessions stop working"
    text created_at
  }
  sessions {
    text token_hash PK "SHA-256 of the cookie token"
    int user_id FK
    text created_at
    text expires_at "8 hours after sign-in"
  }
  tickets {
    int id PK
    text title
    text description
    text category
    text requester_email
    text impact
    text urgency
    text priority
    text status
    text assignee
    text created_at
    text updated_at
    text first_response_at
    text resolved_at
    text response_due_at
    text resolve_due_at "effective deadline, moved later after each hold"
    text on_hold_since "start of current hold, null if not on hold"
    int sla_paused_ms "total time of finished holds"
  }
  ticket_events {
    int id PK
    int ticket_id FK
    text type "created | assigned | status_change | comment | sla_paused | sla_resumed"
    text from_value
    text to_value
    text note
    text actor
    text created_at
    text visibility "public | internal (staff-only work note)"
  }
```

Indexes: `tickets(status)`, `tickets(priority)`, `tickets(requester_email COLLATE NOCASE)`, `ticket_events(ticket_id)`.

`tickets.assignee` and `ticket_events.actor` hold usernames. A requester is linked to their tickets by email, because tickets can also be raised by staff for someone without an account (a phone call, a shared mailbox).

## Request flow: resolving a ticket

1. The dashboard shows only the buttons in `ticket.allowedNextStatuses` (from `workflow.js`).
2. `PATCH /api/tickets/:id/status` with `{ status: "Resolved", note }`; the browser sends the session cookie.
3. The session is looked up (401 if missing or expired). The ticket must be visible to the user (404 otherwise) and the user must be the assigned agent or a lead (403 with the reason otherwise).
4. Zod validates the body. The repository checks the transition is allowed (otherwise `409`) and that a note exists (otherwise `400`).
5. The ticket row is updated (`resolved_at`, `updated_at`) and a `status_change` event is appended with the signed-in username and the note.
6. The dashboard reloads the ticket and its audit trail.

## Authentication and roles

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as app.js
  participant U as auth.js
  participant DB as SQLite
  B->>A: POST /api/auth/login {username, password}
  A->>U: throttle.check(username) (429 after 5 failures in 15 min)
  U->>DB: SELECT user WHERE username = ? AND active = 1
  U->>U: scrypt(password, salt) vs stored hash, constant-time compare<br/>(unknown user → compare against a decoy hash, same timing)
  U->>DB: INSERT session (SHA-256 of a random 32-byte token, expires +8 h)
  A-->>B: Set-Cookie sd_session=token; HttpOnly; SameSite=Lax; Max-Age=28800 (+ Secure over HTTPS)
  B->>A: GET /api/tickets (cookie)
  A->>U: userForToken → user or null (expired / deactivated → null)
  A->>A: requester → filter to their email; staff → all
  A-->>B: tickets, each with permissions {assign, changeStatus, comment}
```

- **One place for the rules.** `domain/permissions.js` holds every "who may do what" rule as a pure function. The routes call it before changing anything, and the same functions produce the `permissions` object sent with each ticket, so the dashboard never shows a button the server would refuse.
- **Requesters** see only tickets whose `requester_email` is theirs (case-insensitive). Someone else's ticket answers **404**, not 403, so ticket ids can't be probed. A requester's new ticket always uses their own email, whatever the request body says.
- **Agents** see the whole queue, can take an unassigned ticket (assign to themselves only) and change the status of tickets assigned to them. **Leads** can assign anyone, reassign, and change any ticket. Both can see reports. Assignees must be active agent or lead accounts.
- **Sessions, not tokens in JavaScript.** The cookie is `HttpOnly` (scripts can't read it), `SameSite=Lax` (not sent with cross-site POST/PATCH), and `Secure` when the request came over HTTPS (directly or via `X-Forwarded-Proto` from a proxy like Render's). As a second CSRF check, a request that changes something with an `Origin` header from another site is refused (403).
- **What's stored.** Passwords only as salted scrypt hashes (`scrypt$N$salt$hash`, so the cost can be raised later). Sessions only as a SHA-256 hash of the token, so a copy of the database can't be used to sign in. Expired sessions are removed at the next sign-in and when used.
- **Signing out** deletes the session row, so the old cookie stops working immediately; deactivating a user (`active = 0`) does the same for all their sessions.
- **Demo mode.** With `SEED_DEMO=true`, 5 fictional accounts are created on first start (tickets and accounts are checked separately, so an existing database also gets the accounts) and `/api/auth/demo` lists them for the sign-in page. Without demo data, the first account is created with `npm run create-user`.

## Internal notes and public replies

A ticket's timeline holds two kinds of note: **public replies**, which the requester sees, and **internal work notes**, which only staff see (vendor case numbers, diagnosis, a colleague's name). The kind is stored on each event as `ticket_events.visibility` (`'public'` or `'internal'`, enforced by a `CHECK` constraint).

```mermaid
flowchart LR
  N["POST /api/tickets/:id/comments {note, visibility?}"] --> P{"noteVisibilities(user, ticket)"}
  P -->|staff: internal, public<br/>default internal| W[(ticket_events.visibility)]
  P -->|requester: public only<br/>internal → 403| W
  W --> H{"GET /history"}
  H -->|staff| ALL[every event]
  H -->|requester| PUB["WHERE visibility = 'public'"]
```

- **Rules in one place.** `noteVisibilities()` in `domain/permissions.js` says which kinds this user may write (the first one is the default); `noteDenied()` gives the reason for a 403. The list is also sent in each ticket's `permissions`, so the dashboard shows the choice only to staff.
- **Internal by default for staff.** Forgetting to choose then keeps a note private; the opposite default would publish it.
- **Filtered in SQL.** For a requester the history query itself leaves out internal rows, so private text never reaches the browser (not just hidden by CSS). Tests check the JSON a requester receives.
- **Status notes are public.** A resolution note or hold reason explains what is happening to the requester's ticket, so it stays visible. To stop internal text leaking through that path, the dashboard disables status buttons while text is typed as an internal note and says why.
- **Upgrade: when in doubt, hide.** Before this, the dashboard labelled every staff note "Work note" but requesters could read them. `migrate()` keeps a note public only if a requester account wrote it; staff notes and notes by unknown authors (from before sign-in existed) become internal.

## SLA clock and On Hold

A ticket waiting on someone outside the service desk (the requester, a vendor, another team) goes **On Hold**, and its resolution clock stops.

```mermaid
sequenceDiagram
  participant A as Agent
  participant R as ticketRepository
  participant S as domain/sla.js
  participant DB as SQLite
  A->>R: status On Hold + reason
  R->>DB: BEGIN · status, on_hold_since = now · events status_change + sla_paused · COMMIT
  Note over DB: clock frozen: breach and "time left" are measured at on_hold_since
  A->>R: status In Progress
  R->>S: resumeSla(ticket, now)
  S-->>R: heldMs, new resolveDueAt = old + heldMs, slaPausedMs += heldMs
  R->>DB: BEGIN · status, resolve_due_at, on_hold_since = null, sla_paused_ms · events status_change + sla_resumed (old → new deadline) · COMMIT
```

- **Where the clock is:** `slaClockTime(ticket, now)` returns `on_hold_since` for a ticket on hold, otherwise `now`. The API's breach check, the report SQL (`COALESCE(on_hold_since, :now) > resolve_due_at`) and the dashboard countdown all use the same idea, so a paused ticket shows the same time left an hour or a day later.
- **Deadline moves on resume, not continuously.** `resolve_due_at` always holds the effective deadline, so the reports keep comparing one column, and a resolved ticket's on-time/late result can be read straight from the row.
- **A hold can't hide a breach.** The deadline moves by the hold time only, so a ticket that was already late when it went on hold is still late afterwards.
- **A reason is required** to put a ticket on hold (400 otherwise), so holds are explainable in an SLA review. The reason is the note on the `status_change` event.
- **"At risk"** is measured against the SLA target itself (`resolveTargetHours` from the API, in SLA hours), not the target plus hold time.
- **Upgrading older databases.** `migrate()` in `db.js` runs on start-up. If the pause columns are missing (a v0.2 database), it adds them in a transaction and replays each ticket's status changes (`holdTimeFromHistory`) to credit holds that already happened and to mark tickets currently on hold. It is a no-op once the columns exist.
- **Average resolution time** in the report is still calendar time (including holds); `slaPausedHours` reports the total time on hold separately.

## Business-hours SLA calendars

P1 tickets are major incidents and run on a 24×7 clock. P2–P4 tickets count only the desk's opening hours. The calendar code lives in `shared/slaCalendar.js` and is imported by both the API and the dashboard, so the server's deadlines and the browser's countdown use exactly the same arithmetic.

```mermaid
flowchart LR
  P[priority] -->|DEFAULT_SLA_POLICY| C{calendar id}
  C -->|P1| T[24x7]
  C -->|P2-P4| B[business: Mon-Fri 08:00-17:00 America/Halifax, minus holidays]
  T & B --> A["addSlaTime(calendar, createdAt, target)"]
  A --> D[(response_due_at, resolve_due_at, sla_calendar)]
  D --> R[breach checks and report SQL compare instants, unchanged]
  D --> U["dashboard: slaTimeBetween(calendar, now, due) = time left"]
```

- **Deadlines stay real instants.** A calendar only decides *which* instant "8 business hours" lands on. Breach checks, the report SQL and the On Hold logic still compare timestamps, so none of them had to change.
- **Two functions do the work:** `addSlaTime(cal, start, ms)` (the deadline for a target) and `slaTimeBetween(cal, a, b)` (SLA time between two instants). They are inverses, and a test checks that on 200 generated cases. Both walk the calendar day by day: skip non-working weekdays and holidays, then take the overlap with that day's opening window.
- **Time zones and daylight saving time.** Opening hours are local (08:00 in Halifax), but deadlines are UTC. `zonedTimeToUtc()` asks `Intl.DateTimeFormat` for the zone's offset on that date, so 08:00 is 12:00 UTC in winter and 11:00 UTC in summer. No date library is needed.
- **Each ticket records its calendar** in `sla_calendar` (`'24x7'` or `'business'`). Changing the policy later doesn't rewrite old deadlines; tickets from before this feature were upgraded to `'24x7'`, the clock they were created on.
- **On Hold on business hours.** When a hold ends, `resumeSla()` measures the hold in the ticket's calendar (`heldSlaMs`) and moves the deadline by that much SLA time. `sla_paused_ms` still records the clock time on hold, which is what a person would call "time on hold".
- **Dashboard.** `GET /api/meta` publishes the targets, the calendars and which priority uses which. `App` loads it with the session and shares it through a React context. Time *left* is SLA time; lateness ("breached 2 h ago") is clock time since the deadline, so it matches the timestamps on the page. Long business-hours countdowns are shown in hours ("66h 50m"), because "2d 18h" would read as calendar days.

## CSV exports for Power BI / Excel

The Reports page answers a fixed set of questions. For anything else (trends by week, breaches by category, workload per agent) staff download two CSV files and model them in Power BI or Excel. [POWER_BI.md](POWER_BI.md) is the user guide: columns, data model, DAX measures.

```mermaid
flowchart LR
  U[Reports page<br/>Export data card] -- "GET /api/exports/tickets.csv?from=&to=" --> G[staff check +<br/>Zod date validation]
  G --> X[exports.js]
  X -- "SELECT * FROM tickets" --> DB[(SQLite)]
  X -- "same rules as the API:<br/>isResolutionBreached, SLA_TARGETS" --> D[domain/sla.js]
  X --> C["toCsv(): RFC 4180,<br/>formula-safe cells, BOM"]
  C --> F[service-desk-tickets.csv<br/>service-desk-ticket-events.csv]
  F --> P[Power BI / Excel<br/>Tickets 1 → * Events on ticket_id]
```

- **Two flat tables, not one wide one.** `tickets` (one row per ticket) and `ticket events` (one row per audit event) join on `ticket_id`, which is how Power BI wants a fact table and its detail. The events file contains the events of the tickets in the tickets file, so a date range never leaves orphan rows.
- **The SLA results are worked out in the export, by the app's own functions.** `resolution_sla` / `is_breached` come from `isResolutionBreached()`, the same function behind the API, the dashboard countdown and (as SQL) the Reports page. A BI author doesn't have to re-implement the On Hold or business-hours rules in DAX, and the tests check that breaches, open tickets, compliance, average resolution time and counts by priority/status in the export match `reports.summary()` (right after seeding, and a week later when demo tickets have breached).
- **Local dates.** Timestamps stay UTC, but `created_date_local` is the desk's date (America/Halifax via `Intl`), and the `from`/`to` filter uses it, so a ticket raised at 21:30 on Tuesday is a Tuesday ticket, not a Wednesday one.
- **Data minimisation.** No requester emails, descriptions or note text; requester actions are counted as `actor_role = requester` without a name. Staff usernames stay, because workload reports need them.
- **Safe CSV.** RFC 4180 quoting, CRLF, a UTF-8 byte-order mark for Excel, and a leading `'` on text starting with `= + - @`, tab or CR (CSV/formula injection). `Cache-Control: no-store`, and `X-Row-Count` for scripts.
- **Download by link.** The dashboard uses plain `<a href download>` links, so the browser sends the session cookie and saves the file under the name the server gives (`Content-Disposition`); no blob handling in JavaScript.

## Key decisions

| Decision | Why | Trade-off / next step |
|---|---|---|
| Priority derived from impact × urgency | Consistent triage between agents; mirrors ITIL practice | Matrix is hard-coded; could move to configuration |
| SLA due dates stored at creation | Changing SLA targets later doesn't rewrite history | — |
| Business-hours calendar picked by priority (P1 24×7, P2–P4 business hours) and stored per ticket | Matches how service desks staff P1 on-call vs. office hours; policy changes don't rewrite old deadlines | One calendar for the whole desk; per-team or per-customer calendars would need a calendar table |
| Calendar code shared by API and dashboard (`shared/`), no date library | One implementation, tested once; `Intl` already knows time-zone rules | The holiday list is code, not data an admin can edit; it needs a yearly update |
| Lateness shown in clock time, time left in SLA time | "Breached 2 h ago" matches the timestamps; "6 h left" matches the working time an agent has | Two kinds of duration on one screen, so the business-hours label says "outside hours" when the clock is stopped |
| On Hold pauses the clock by moving the stored deadline on resume | One deadline column for reports; resolved tickets keep a fixed answer; the audit trail shows each move | Two extra columns to keep consistent, so status changes now run in a transaction |
| Schema upgrade in code (`migrate()`), replayed from the audit trail | The live demo and local databases keep working without a manual step | No migration tool yet; a numbered-migration approach (like Flyway) fits once PostgreSQL arrives |
| Append-only audit table | Who-did-what-when is required for escalations and SLA reviews | Grows over time; would need archiving at scale |
| SQLite via built-in `node:sqlite` | Zero setup for reviewers; real SQL for reporting | Single-writer; PostgreSQL is the next step for multi-user deployments |
| Injected clock (`now()`) | Tests can simulate hours passing in milliseconds | Slightly more plumbing in the repository |
| No chart library | The report only needs bar charts of counts; keeps the bundle small | Richer analytics go through the CSV export into Power BI |
| CSV export with SLA results precomputed by the app (not raw tables + DAX rules) | BI numbers can't drift from the app's own rules; the tests reconcile them with the Reports page | `resolution_sla` for open tickets is a snapshot at export time; a scheduled refresh would need a hosted database (PostgreSQL option) |
| Export leaves out emails, descriptions, notes and requester names | A report needs counts and times; exported files get copied and emailed | Can't build a "tickets per requester" chart; the ticket id links back to the app, where access is checked |
| Server-side sessions in an HttpOnly cookie (not a JWT in local storage) | Sign-out and deactivation take effect immediately; scripts can't read the token | One database lookup per request (cheap with the primary key); a shared session store would be needed for several servers |
| scrypt from `node:crypto`, no auth library | No extra dependencies; memory-hard hashing; easy to explain | No password reset or MFA yet; a real deployment would use the organisation's single sign-on (SAML/OIDC) |
| Permissions as pure functions sent with each ticket | One source of truth for the API and the UI; every rule unit-tested | The UI still needs a page reload to see permission changes made by someone else |
| 404 for other people's tickets | Doesn't reveal which ticket ids exist | Slightly less obvious to debug than a 403 |
| Note visibility stored per event, filtered in the history query | Private notes never leave the server for a requester; one table keeps the whole timeline in order | Every new event type must choose a visibility; anything not marked internal is public |
| Staff notes internal by default; status buttons off while an internal note is typed | The mistake that hurts (publishing a private note) needs a deliberate choice | Resolving with a note takes one extra click ("Reply to requester") |
| In-memory sign-in throttle per username | Slows password guessing with no extra infrastructure | Resets on restart and isn't shared between processes; per-IP limits would be the next step |

## Testing strategy

- **Domain tests** — every priority combination, SLA due-date maths, breach edge cases, allowed/blocked transitions.
- **Business-hours tests** — opening/closing edges, weekends, holidays, a daylight-saving change, adding and measuring agree on 200 generated cases, invalid calendars rejected, P3 deadlines across a weekend, a weekend hold that moves the deadline by 2 business hours, reports not counting weekend time as a breach, and upgrading a database from before calendars (`server/tests/businessHours.test.js`). Client tests cover the countdown in business hours, "outside hours", and the 24×7 fallback.
- **Note visibility tests** — which roles may write which kind, the default per role, 403 for a requester's internal note with nothing written, 400 for an unknown value, the database `CHECK`, the requester's JSON never containing internal text, the demo data, and upgrading databases with and without a users table (`server/tests/notes.test.js`). Client tests cover the picker, the disabled status buttons and the "Staff only" marking; a Playwright test runs the agent → requester journey.
- **SLA pause tests** — clock frozen on hold, deadline moved by the exact hold time, several holds add up, breach before a hold stays a breach, hold reason required, report counts, and upgrading a v0.2 database (`server/tests/slaPause.test.js`).
- **API tests (Supertest)** — full ticket lifecycle against an in-memory database with a controllable clock, validation errors, 404/409 paths, report numbers.
- **Auth tests** — hashing and salts, cookie flags (HttpOnly, SameSite, Secure behind HTTPS), same answer for wrong user and wrong password, token stored only as a hash, lock-out after 5 failures and release after 15 minutes, sign-out, 8-hour expiry, deactivated users, cross-site requests blocked, every protected endpoint answers 401 without a sign-in (`server/tests/auth.test.js`).
- **Role tests** — the permission rules as pure functions, then through the API: requesters limited to their own tickets (404 for others), agents only self-assign and only work their own tickets, leads reassign, assignees must be active staff (`server/tests/roles.test.js`). The older API and SLA tests sign in as a lead or agent through a shared helper (`server/tests/helpers.js`).
- **Export tests** — CSV quoting and formula protection (read back with a small RFC 4180 parser), every SLA status, local dates across daylight saving, requesters not named, the export reconciling with the Reports page on demo data, staff-only access, date-range filtering and file names, invalid ranges refused, reopen counts (`server/tests/exports.test.js`). Client tests cover the export links and the backwards-range message.
- **Seed test** — demo data follows the same workflow rules as real use.
- **Component tests (React Testing Library)** — queue rendering and filtering, only-allowed actions on the ticket page, resolution note requirement, live priority preview on the create form; sign-in (demo button, wrong password, session ended), navigation per role, and the ticket page for a requester, an agent on someone else's ticket, an agent taking a ticket and a lead assigning from the staff list. `fetch` is mocked.
- **Browser tests (Playwright)** — the real server with demo data in Chromium: each role's main journey, the API refusing what the UI hides, downloading both CSV exports from the Reports page (row count matches the report), and no horizontal scrolling at 390 px. Any console error fails a test (`e2e/`).
- **CI** — lint, tests and build on every push/PR; the browser tests; then a Docker build and a container smoke test that signs in with a demo account.
