# Development log

What changed each day, why, and what to understand about it. Each entry ends with interview practice questions.

---

## 2026-11-26 — v0.1: ticket API, SLA rules, workflow, reporting

### What was built

| Area | What | File |
|---|---|---|
| Priority | ITIL impact × urgency matrix → P1–P4 | `server/src/domain/sla.js` |
| SLA | Response/resolution targets, due dates, breach check | `server/src/domain/sla.js` |
| Workflow | Allowed status transitions; reopen from Resolved | `server/src/domain/workflow.js` |
| Database | `tickets` and `ticket_events` (audit) tables, indexes | `server/src/db.js` |
| Business rules | Create, list, assign, change status, comment, history | `server/src/ticketRepository.js` |
| Reporting | SLA breaches, compliance %, average resolution time, counts | `server/src/reports.js` |
| API | 10 endpoints, Zod validation, central error handler | `server/src/app.js` |
| Tests | 28 tests (domain + API), in-memory DB, controllable clock | `server/tests/` |
| CI | Lint + tests on every push / PR | `.github/workflows/ci.yml` |

### Key concepts

**Impact vs urgency.** Impact is how much of the business is affected; urgency is how fast it must be fixed. Deriving priority from both makes triage consistent between agents. A whole-office outage (High/High) is P1; one person's cosmetic issue (Low/Low) is P4.

**SLA (service level agreement).** A promise of how fast the desk will respond and resolve. We store the due times when the ticket is created so later rule changes don't rewrite history.

**Breach logic.** A ticket is breached if it was resolved after its due time, *or* it is still open and the due time has passed. The SQL uses `CASE WHEN` for both cases.

**State machine.** `workflow.js` lists which statuses can follow each status. Anything else returns HTTP 409 (Conflict), because the request is valid but conflicts with the ticket's current state.

**Audit trail.** `ticket_events` is append-only. Support teams need to show who changed what and when (for escalations, audits, and reviewing SLA breaches).

**Repository pattern.** All SQL lives in `ticketRepository.js` and `reports.js`; routes only validate input and call it. Every query uses `?` parameters, which prevents SQL injection.

**Testable time.** The app takes a `now()` function. Tests pass a fake clock and "advance" it, so we can test an 8-hour SLA breach in milliseconds.

**`julianday()`.** SQLite function that turns a timestamp into a day number; subtracting two and multiplying by 24 gives hours.

### Verified today
- `npm test`: 28/28 passing · `npm run lint`: clean
- Server started against a file database; created a ticket and read the report successfully

### Practice questions
1. A user reports their own mouse is broken but they have a spare. What impact, urgency and priority would you give it, and why?
2. Why does changing a "Closed" ticket return 409 rather than 400?
3. How does the report decide a ticket has breached its SLA? Walk through the SQL.
4. Why store `resolve_due_at` on the ticket instead of calculating it every time?
5. How do the tests check an SLA breach without waiting hours?
6. What is SQL injection and how does this code prevent it?

---

## 2026-11-26 — v0.2: React agent dashboard, demo data, Docker

### What was built

| Area | What | Files |
|---|---|---|
| Dashboard | Queue with priority/status badges, filters and live SLA countdown | `client/src/pages/QueuePage.jsx`, `client/src/sla.js`, `client/src/useNow.js` |
| Ticket detail | Details, actions limited to allowed transitions, resolution-note rule, audit trail timeline | `client/src/pages/TicketPage.jsx` |
| Create ticket | Form with live impact × urgency priority preview | `client/src/pages/NewTicketPage.jsx` |
| Reports | KPI tiles and bar charts from `/api/reports/summary` | `client/src/pages/ReportsPage.jsx` |
| Demo data | 8 fictional tickets walked through the real workflow | `server/src/seed.js` |
| Serving | Express serves the built dashboard; optional seeding on start | `server/src/app.js`, `server/src/index.js` |
| Docker | Two-stage image, non-root, health check; Compose with a data volume | `Dockerfile`, `docker-compose.yml` |
| Docs | Architecture doc with diagrams and design decisions; screenshots | `docs/` |
| Tests | +11 (client components, SLA countdown, seed) → 39 total | `client/tests/`, `server/tests/seed.test.js` |
| CI | Adds build step, Docker build and container smoke test | `.github/workflows/ci.yml` |

### Key concepts

**Show only valid actions.** The API returns `allowedNextStatuses` for each ticket, and the UI renders buttons only for those. The server still enforces the rule (409) — the UI just avoids offering mistakes. *Validate on the server, guide in the client.*

**SLA countdown states.** `sla.js` classifies a ticket as on track, at risk (under 25% of its window or under an hour left), breached, or met. `useNow()` re-renders every 30 seconds so the countdown stays current without reloading data.

**Effects that fetch.** Each page fetches inside `useEffect` and ignores the result if the component has unmounted (`cancelled` flag) — this avoids "state update on unmounted component" bugs when the user navigates quickly.

**Mocking `fetch` in component tests.** Tests replace `fetch` with a fake that returns prepared JSON, so they check what the user sees and what the page sends to the API without a server.

**Seeding through the real rules.** Demo tickets are created and moved through the same repository functions the API uses, with a fake clock set in the past — so the audit trail and SLA figures are internally consistent.

**One process in production.** Vite builds static files; Express serves them and the API on the same port. No CORS configuration needed.

**Known limitation (documented).** The SLA clock keeps running while a ticket is On Hold, which is why the "new hire login" demo ticket shows as breached. Pausing the clock is a v0.3 item.

### Verified today
- `npm run lint` clean · `npm test` 39/39 · `npm run build` succeeds
- Ran the production server with demo data; checked queue, ticket detail, new ticket and reports in headless Chrome and captured screenshots
- Docker image not built locally (no Docker daemon here); CI builds and smoke-tests it

### Practice questions
1. If the UI already hides invalid buttons, why does the server still return 409 for invalid status changes?
2. How does the queue decide a ticket is "at risk"? What would you change for a P1?
3. Why does the ticket page use a `cancelled` flag inside `useEffect`?
4. How do the component tests check the right request is sent without a running API?
5. The SLA clock doesn't pause On Hold. How would you implement pausing, and which table would you use to calculate it?
6. Walk through what happens, end to end, when an agent clicks "Move to Resolved".

---

## 2026-12-07 — v0.3 (a): SLA clock pauses while a ticket is On Hold

### Why
In v0.2 the resolution clock kept running while a ticket was On Hold, so a ticket waiting on another team (the "new hire cannot log in" demo ticket) showed as breached even though the service desk couldn't do anything. Real service desks stop the clock while they wait on the requester, a vendor or another team. This was the documented known limitation and the first v0.3 item.

### What changed

| Area | What | Files |
|---|---|---|
| Domain rules | `slaClockTime` (clock frozen at the start of a hold), `resumeSla` (move the deadline by the hold time), `holdTimeFromHistory` (rebuild holds from the audit trail), `formatDuration`; `isResolutionBreached` respects holds | `server/src/domain/sla.js` |
| Data | New columns `on_hold_since`, `sla_paused_ms`; `resolve_due_at` is now the *effective* deadline | `server/src/db.js` |
| Upgrade | `migrate()` adds the columns to a v0.2 database and credits past holds by replaying the audit trail; runs once, in a transaction | `server/src/db.js` |
| Workflow | Going On Hold needs a reason (400 otherwise); pause and resume write `sla_paused` / `sla_resumed` audit events (resume records old → new deadline); ticket row and events are written in one transaction | `server/src/ticketRepository.js` |
| Reports | Breach check uses `COALESCE(on_hold_since, now)`; new `onHold` count and `slaPausedHours` | `server/src/reports.js` |
| Dashboard | "Paused · 4h 30m left" state; "Breached … before hold"; "at risk" measured against the SLA target, not target + hold time; ticket page shows "On hold since" and "Time on hold", explains SLA events, and needs a note for On Hold; report tile shows how many open tickets are on hold | `client/src/sla.js`, `client/src/pages/*`, `client/src/components/Badges.jsx` |
| Demo data | The on-hold ticket has a reason; the Excel ticket now has a 2.5 h hold that was resumed, so the audit trail shows both events | `server/src/seed.js` |
| Tests | +17 (12 server, 5 client) → 56 | `server/tests/slaPause.test.js`, `server/tests/seed.test.js`, `client/tests/*` |
| Docs | README (feature, On Hold rule with an example, 2 screenshots), ARCHITECTURE (sequence diagram, rules, 2 decisions, data model) | `README.md`, `docs/` |

### Key concepts

**Moving the deadline instead of subtracting time everywhere.** There are two ways to pause an SLA: keep the original deadline and subtract paused time in every calculation, or move the deadline when the hold ends. I chose the second, so `resolve_due_at` always means "the deadline that applies now". The report SQL keeps comparing one column, and a resolved ticket's "on time / late" never changes later.

**Frozen clock during a hold.** While a ticket is on hold, nothing is compared with the current time. The breach check, the report and the dashboard all use the moment the hold started. That's why the demo ticket shows "Paused · 4h 30m left" no matter when you look.

**A hold can't hide a breach.** The deadline only moves by the hold time. If a ticket was already an hour late when it went on hold, it is still an hour late when it comes back.

**Reason required.** Without it, an agent could park any ticket just before it breaches. Requiring a reason (stored on the audit event) makes every hold explainable in an SLA review.

**One transaction per status change.** A status change now updates three things (status, deadline, hold fields) and writes two audit events. `BEGIN … COMMIT` means either all of it is saved or none of it is, so the audit trail can't disagree with the ticket.

**Upgrading a live database.** The demo on Render already has a v0.2 database. `CREATE TABLE IF NOT EXISTS` doesn't add new columns, so `migrate()` checks `PRAGMA table_info`, adds the columns, and replays each ticket's status changes to work out past holds. Running it twice changes nothing. Because every change is in the audit trail, the history could be recalculated without guessing.

### Verified
- `npm run lint` clean · `npm test` 56/56 · `npm run build` succeeds
- Ran the production build with demo data in Chromium: queue shows "Paused · 4h 30m left" for the on-hold ticket; resuming it from the UI gave "4h 30m left" again and added "SLA clock restarted · resolution now due …" to the audit trail; "Move to On Hold" stays disabled until a note is typed; no console errors
- Demo report: SLA breaches 3 → 2 (the on-hold ticket is no longer counted), 1 open ticket on hold, 2.5 h total on hold
- Upgrade: seeded a database with the code from `main` (v0.2), opened it with this branch: columns added, the on-hold ticket marked as paused from its audit trail, deadlines of other tickets unchanged
- Not changed here: at 390 px the sidebar and ticket details are wider than the screen. Same widths on `main`, so it's an existing layout issue, to fix separately

### Practice questions
1. Why does the code move the deadline when a hold ends instead of subtracting paused time in every query?
2. A P2 ticket goes on hold with 1 hour left and stays on hold for 2 days. What does the dashboard show during the hold, and what is the new deadline after it?
3. How do you stop agents from using On Hold just to avoid breaching an SLA?
4. Why do the status update and the audit events need to be in one transaction?
5. The live demo already had data when this feature was added. How did you add the new columns and work out past holds?
6. The report's average resolution time still includes hold time. When would you want calendar time and when SLA time?

---

## 2026-12-09 — v0.3 (b): sign-in and roles (requester / agent / team lead) + phone layout

### Why
Until now anyone who could reach the app could do anything, and the "who" in the audit trail came from an `X-Agent` header the browser could set to any name. An audit trail is only worth something if the actor is real. Service desks also need different views: the person who raised a ticket should see their own tickets and nothing else, an agent works the queue, and a team lead assigns work and looks at the numbers. This was the second v0.3 item. The phone layout fix (the page was 693 px wide on a 390 px phone) went into the same UI pass.

### What changed

| Area | What | Files |
|---|---|---|
| Accounts | `users` table (username, display name, email, role, scrypt password hash, active); `npm run create-user` (asks for the password, so it isn't in shell history) | `server/src/db.js`, `server/src/auth.js`, `server/src/createUser.js` |
| Sessions | `sessions` table storing a SHA-256 hash of a random token; `HttpOnly` + `SameSite=Lax` cookie, `Secure` over HTTPS; 8-hour limit; sign-out deletes the session | `server/src/auth.js`, `server/src/app.js` |
| Sign-in safety | Same message for unknown user and wrong password (with a decoy hash so timing matches too); 5 failures lock a username for 15 minutes (429 + Retry-After); cross-site `Origin` refused on changes | `server/src/auth.js`, `server/src/app.js` |
| Rules | `permissions.js`: who can see, reply, assign (any / self / none), change status, see reports. Routes check them; each ticket carries `permissions` for the UI | `server/src/domain/permissions.js`, `server/src/app.js` |
| API | `/api/auth/login`, `logout`, `me`, `demo`; `/api/agents`; tickets and reports need a sign-in (401), not allowed → 403 with the reason, someone else's ticket → 404; assignees must be active staff; the actor is always the signed-in user | `server/src/app.js`, `server/src/ticketRepository.js` |
| Demo data | 5 fictional accounts (password `demo1234`) when `SEED_DEMO=true`, also added to an existing database; Taylor Reid (requester) owns 3 demo tickets | `server/src/seed.js`, `server/src/index.js` |
| Dashboard | Sign-in page with one-click demo accounts; navigation per role ("My tickets" for requesters, no Reports); "Assigned to me" filter; ticket page shows only allowed actions: a staff drop-down for leads, "Assign to me" for agents, an explanation when an agent can't change a colleague's ticket, "Send reply" for requesters; requesters don't type an email on new tickets; an expired session returns to sign-in with a message | `client/src/*` |
| Phone layout | Sidebar becomes a top bar; queue scrolls inside its own box (Category hidden, titles kept readable); details list stacks; long emails wrap | `client/src/styles.css` |
| Tests | +44 → 100 (server 76, client 24); 7 Playwright browser tests in a new CI job; the Docker smoke test now signs in | `server/tests/*`, `client/tests/roles.test.jsx`, `e2e/`, `.github/workflows/ci.yml` |
| Docs | README (roles table, demo accounts, API, 6 new/updated screenshots), ARCHITECTURE (sign-in sequence diagram, rules, data model, 5 decisions), `e2e/README.md` | |

### Key concepts

**Authentication vs authorisation.** Authentication answers "who are you?" (the sign-in). Authorisation answers "what may you do?" (`permissions.js`). Keeping them apart means a new rule never touches the password code.

**Why a session cookie and not a token in local storage.** The session token sits in an `HttpOnly` cookie, so JavaScript on the page (including injected script) can't read it. The server keeps the session in a table, so signing out or deactivating an account works immediately. A JWT can't be taken back before it expires.

**CSRF.** Because the browser sends cookies automatically, another website could try to make the user's browser send a request. `SameSite=Lax` stops the cookie being sent on cross-site POST/PATCH, and the server also refuses a change whose `Origin` is a different site.

**Storing secrets as hashes.** Passwords are stored as salted scrypt hashes; scrypt is deliberately slow and memory-hungry, so guessing is expensive. Session tokens are stored as SHA-256 hashes: they are already long and random, so a fast hash is enough, and a stolen database copy contains nothing usable to sign in.

**Not leaking information.** "Incorrect username or password" for both cases, the same time taken for both (decoy hash), and 404 for a ticket you aren't allowed to see. Each stops someone learning which usernames or ticket ids exist.

**The server decides; the UI follows.** The API checks every rule itself. It also sends `permissions` with each ticket, made by the same functions, so the dashboard shows exactly the actions that will work. The browser tests check both halves: the requester has no status buttons *and* the API answers 403 if they try anyway.

**Testing with time.** Sessions last 8 hours, but the SLA tests move the clock forward by days. The test helper signs in with a longer session; a separate test checks that the real limit ends a session at exactly 8 hours.

### Verified
- `npm run lint` clean · `npm test` 100/100 · `npm run build` succeeds · `npm run test:e2e` 7/7 in Chromium (about 5 s)
- The 390 px browser test fails on the old stylesheet (page 677–693 px wide) and passes with the new one
- Opened a database created by `main`'s code with this branch and `SEED_DEMO=true`: the tables were added, the 5 demo accounts created, reports gave 401 without a sign-in and 200 after signing in as `team.lead`
- `npm run create-user` with a piped password creates a lead; a 5-character password is refused (exit code 1)
- Screenshots taken from the production build with the demo data (desktop 1400 px; phone 390 px)

### Practice questions
1. What is the difference between authentication and authorisation? Where is each one in this code?
2. Why is the session token in an `HttpOnly` cookie rather than in local storage? What does `SameSite=Lax` protect against?
3. Why does the server return 404, not 403, when a requester opens someone else's ticket?
4. Passwords use scrypt but session tokens use SHA-256. Why is a fast hash fine for one and not the other?
5. The dashboard already hides buttons a user can't use. Why must the API check permissions again?
6. An agent leaves the organisation. What happens to their open sessions and their tickets, and what would you add next (for example, reassigning their open tickets)?

---

## 2026-12-10 — v0.3 (c): business-hours SLA clock

### Why
Until now every SLA ran 24 hours a day. A P3 raised at 16:30 on a Friday had a 24-hour target, so it showed as breached by Saturday afternoon, when nobody is meant to be working. Real service desks measure most tickets in business hours and keep only major incidents (P1) on a 24×7 clock. This was the last v0.3 item, and it builds on the On Hold pause from v0.3 (a).

### What changed

| Area | What | Files |
|---|---|---|
| Calendars | 24×7 and business-hours calendars: `addSlaTime` (deadline for a target), `slaTimeBetween` (SLA time between two instants), `isWorkingTime`, `nextWorkingTime`, time-zone and DST handling with `Intl`, validation, demo holiday list | `shared/slaCalendar.js` |
| Policy | `DEFAULT_SLA_POLICY`: P1 24×7, P2–P4 business hours; `calculateDueDates` and `resumeSla` take a calendar | `server/src/domain/sla.js` |
| Tickets | New `sla_calendar` column chosen from the priority at creation; API returns `slaCalendar`, `responseTargetHours`, `resolveTargetHours`; a hold moves the deadline by its business-hours part and the audit note says so | `server/src/ticketRepository.js`, `server/src/db.js` |
| Upgrade | `migrate()` now runs in steps; existing tickets get `'24x7'`, so their deadlines don't change | `server/src/db.js` |
| API | `GET /api/meta` publishes targets, calendars and which priority uses which | `server/src/app.js` |
| Dashboard | Policy loaded with the session (React context); countdown in business hours, "outside hours" with the restart time in the tooltip, long countdowns in hours; ticket page "SLA hours" row | `client/src/sla.js`, `client/src/slaPolicy.js`, `client/src/components/Badges.jsx`, `client/src/pages/TicketPage.jsx`, `client/src/App.jsx` |
| Docker / CI | Image copies `shared/`; the smoke test checks `/api/meta` | `Dockerfile`, `.github/workflows/ci.yml` |
| Tests | +31 (23 server, 8 client) and 1 Playwright test | `server/tests/businessHours.test.js`, `client/tests/sla.test.jsx`, `e2e/slaHours.spec.js` |
| Docs | README (feature, calendar table with examples, 2 screenshots), ARCHITECTURE (new section with diagram, 3 decisions) | |

### Key concepts

**Deadline as an instant.** "8 business hours" is turned into a real UTC timestamp when the ticket is created. Everything that checks breaches (the API, the report SQL, the On Hold logic) still just compares timestamps, so none of it changed. Only the step that *picks* the deadline, and the countdown that shows time left, know about calendars.

**Walking the calendar.** To add 8 business hours from Friday 15:00, go day by day: Friday has 2 hours left before 17:00, Saturday and Sunday are skipped, Monday supplies the remaining 6 → Monday 14:00. Measuring time between two instants walks the same days and adds up the overlap with each opening window. The two functions are inverses, and a test checks that on 200 generated start times and durations.

**Time zones and daylight saving.** Opening hours are local ("08:00 in Halifax") but the database stores UTC. 08:00 in Halifax is 12:00 UTC in winter and 11:00 UTC in summer. `Intl.DateTimeFormat` knows the rules for every zone, so the code asks it for the local time of an instant and works out the offset; a test crosses the March 2027 change.

**Calendar stored per ticket.** If the policy changes (say P2 moves to 24×7), tickets already open keep the clock they were promised. It's the same idea as storing due dates at creation. The upgrade gives every older ticket `'24x7'`, the clock it was created on.

**On Hold on business hours.** A hold from Friday 16:00 to Monday 09:00 is 65 hours on the wall, but only 2 of them were business hours (16:00–17:00 Friday, 08:00–09:00 Monday). The deadline moves later by 2 business hours, not 65 hours. "Time on hold" on the ticket still shows the 65 hours, because that's what the requester experienced.

**Same code in the browser and the server.** The calendar file has no dependencies, so the API and the React app import the same functions. The server publishes the calendar in `/api/meta`, so the dashboard can never count down on different hours than the server used.

### Verified
- `npm run lint` ✅ · `npm test` 131/131 (was 100) ✅ · `npm run build` ✅ · Playwright 8/8 in Chromium ✅
- Production build checked at 19:50 Halifax time (after closing): P1 counts down normally, P2–P4 show "· outside hours", the ticket page says the clock restarts Fri 08:00; no console errors; no horizontal scroll at 390 px
- Upgrade: a database without `sla_calendar` keeps its tickets' deadlines and marks them `'24x7'`; running the upgrade again changes nothing

### Limits (documented, not hidden)
- One calendar for the whole desk; per-team or per-customer calendars would need a calendar table.
- Holidays are a list in code (2026–2027 demo list); a real desk would maintain them as data.
- Average resolution time in the report is still clock time.

### Practice questions
1. Why store the deadline as a UTC timestamp instead of storing "8 business hours" and working it out in every query?
2. A P2 (8 h) is raised Friday at 15:00 with Mon–Fri 08:00–17:00 hours. When is it due? What if Monday is a holiday?
3. How does the code find 08:00 in Halifax in UTC, and what goes wrong if you hard-code UTC−4?
4. Why does each ticket remember its calendar? What would happen to open tickets if you didn't?
5. A ticket goes on hold Friday 16:00 and comes off Monday 09:00. How far does the deadline move, and why is that fair?
6. Why do the server and the dashboard share one calendar file, and how does the dashboard get the holiday list?

---

## 2026-12-11 — v0.4 (a): CSV export for Power BI / Excel

### Why
The Reports page answers a fixed set of questions. A support lead also wants trends by week, breaches by category, workload per agent and reopen rates, and in most organisations those live in Power BI or Excel, not in the ticketing tool. This is the first v0.4 item, and it also feeds the planned IT Operations Analytics project.

### What changed

| Area | What | Files |
|---|---|---|
| Export logic | Two tables: tickets (25 columns, SLA results worked out) and ticket events (9 columns); `csvCell`/`toCsv` (RFC 4180, formula-safe); `responseSlaStatus`, `resolutionSlaStatus`; local dates via `Intl`; date-range filter; requester actions not named | `server/src/exports.js` |
| API | `GET /api/exports/tickets.csv` and `/api/exports/ticket-events.csv`, staff only, optional `from`/`to` (validated real dates, not backwards), `Content-Disposition` file names, UTF-8 BOM, `Cache-Control: no-store`, `X-Row-Count` | `server/src/app.js` |
| Dashboard | "Export data" card on the Reports page: date pickers, two download links, message for a backwards range | `client/src/pages/ReportsPage.jsx`, `client/src/api.js`, `client/src/styles.css` |
| Power BI guide | Column dictionary, Power Query types, date table, relationships, 10 DAX measures, suggested visuals, Excel steps | `docs/POWER_BI.md` |
| Tests | +28 (24 server, 4 client) and 2 Playwright tests | `server/tests/exports.test.js`, `client/tests/exports.test.jsx`, `e2e/exports.spec.js` |
| CI | Docker smoke test downloads the tickets CSV as the demo lead | `.github/workflows/ci.yml` |
| Docs | README (feature, API rows, screenshot), ARCHITECTURE (new section + diagram, 2 decisions, testing) | |

### Key concepts

**Why precompute SLA results in the export.** The breach rule isn't simple any more: On Hold freezes the clock, P2–P4 count business hours, and a hold that starts after the deadline can't hide a breach. If the export only gave raw timestamps, every BI author would have to rewrite that in DAX and would probably get it slightly wrong. So the export calls the same `isResolutionBreached()` the API uses and writes the answer (`resolution_sla`, `is_breached`). Tests compare the export with the Reports page: breaches, open, on hold, hours on hold, compliance, average resolution and counts by priority/status must match, both right after seeding and a week later when tickets have breached.

**Fact table and detail table.** Power BI works best with a "star": a table of things you count (tickets), tables that describe them (dates), and detail rows (events) linked by a key. `ticket_id` is that key. The events file only contains events of the exported tickets, so the relationship has no orphans.

**CSV injection.** Excel runs a cell that starts with `=` as a formula. A requester could title a ticket `=HYPERLINK("http://evil…","Click")`, and the lead who opens the export would get a live link. Text starting with `= + - @`, tab or CR gets a leading apostrophe, which spreadsheets show as plain text. Real numbers (like `-3`) aren't text, so they're left alone.

**Data minimisation.** Exported files get emailed and copied to shared drives, where the app can't check who reads them. A report needs counts and times, so the export leaves out emails, descriptions, note text and requester names. Staff usernames stay, because workload reports need them.

**Local dates.** Timestamps stay UTC (no ambiguity), but `created_date_local` and the date filter use Halifax time. Otherwise a ticket raised at 21:30 on Tuesday would land on Wednesday in a daily chart.

**Download with a plain link.** The browser sends the session cookie with an `<a href download>` link and saves the file under the server's `Content-Disposition` name, so no JavaScript has to build a file.

### Verified
- `npm run lint` ✅ · `npm test` 159/159 (was 131) ✅ · `npm run build` ✅ · Playwright 10/10 in Chromium ✅
- Production build with demo data: both files downloaded as the demo lead; read with pandas (`encoding="utf-8-sig"`): ids and flags parse as integers, hours as decimals, timestamps as UTC date-times; 8 tickets / 39 events, no orphan events; compliance 100 %, average resolution 19.67 h, 0 breaches, 5 open, all equal to `/api/reports/summary`; no console errors; no horizontal scroll at 390 px
- Not verified here: Power BI Desktop itself (not available in this environment). The DAX in `docs/POWER_BI.md` is written against the columns; the definitions match the tested figures

### Limits (documented, not hidden)
- `resolution_sla` for open tickets is a snapshot at export time.
- No scheduled refresh: Power BI would need to reach a hosted database (part of the PostgreSQL option).
- No `.pbix` file in the repo.

### Practice questions
1. Why does the export include `resolution_sla` and `is_breached` instead of letting Power BI work them out from the timestamps?
2. What is CSV (formula) injection, and why doesn't `-3` get an apostrophe while `-cmd` does?
3. Why two files joined on `ticket_id` instead of one wide file? What would go wrong with a date filter if the events file were filtered by event date?
4. Which data did you leave out of the export, and how would you answer "how many tickets did each requester raise?" without it?
5. A ticket is raised at 21:30 Halifax time on 8 December. Which date does it get in the export, and why does that matter for a daily chart?
6. How do you know the Power BI numbers will match the app's Reports page?

---

## 2026-12-15 — v0.4: internal notes vs public replies

### Why
Since sign-in arrived (v0.3 b), requesters can open their own tickets, and they could read **every** note on them, although the dashboard called staff notes "work notes". Real service desks keep two streams apart: what the customer is told, and what the team writes to each other (vendor case numbers, diagnosis, "waiting on Marcus"). This change separates them.

### What was built

| Area | What | File |
|---|---|---|
| Rules | `noteVisibilities()` (staff: internal + public, default internal; requester: public only), `noteDenied()`, `canViewEvent()`; sent in each ticket's `permissions.noteVisibilities` | `server/src/domain/permissions.js` |
| Database | `ticket_events.visibility` (`'public'`/`'internal'`, `CHECK` constraint) | `server/src/db.js` |
| Upgrade | `migrate()` step 3: existing notes stay public only if a requester account wrote them; all others become internal (no users table → all internal) | `server/src/db.js` |
| API | `POST /comments` takes optional `visibility` (requester + internal → 403, unknown → 400); `GET /history` for a requester filters internal rows **in the SQL query** | `server/src/app.js`, `server/src/ticketRepository.js` |
| Dashboard | Staff pick "Internal note" (default) or "Reply to requester"; buttons say which ("Add internal note" / "Send reply to requester"); internal notes highlighted with a "Staff only" badge; status buttons disabled while text is typed as an internal note, with the reason | `client/src/pages/TicketPage.jsx`, `client/src/api.js`, `client/src/styles.css` |
| Demo data | Ticket 2 has an internal note with the IAM team's reference; ticket 5 has an internal note, an agent question to the requester and Taylor's answer | `server/src/seed.js` |
| Tests | +16 (12 server, 4 client), +1 Playwright journey (agent → requester) | `server/tests/notes.test.js`, `client/tests/notes.test.jsx`, `e2e/notes.spec.js` |
| Docs | README (feature, roles table, API, 2 screenshots), ARCHITECTURE (new section + diagram, data model, 2 decisions, testing) | |

### Key concepts

**Filter on the server, not in the browser.** Hiding internal notes with CSS or a React `if` would still send them to the requester's browser, where anyone can read them in the developer tools. The history query adds `AND visibility = 'public'` for a requester, so the text never leaves the database. A test checks the raw JSON a requester receives.

**Safe defaults.** A staff note is internal unless the agent picks "Reply to requester". If someone forgets to choose, the result is a private note that can be repeated as a reply, not a private note shown to a customer.

**The side door: status notes.** A resolution note or hold reason is shown to the requester (it explains what happened to their ticket). So text typed with "Internal note" selected could have leaked by clicking "Move to Resolved". The status buttons are disabled in that state, with a message saying why. The cost is one extra click when resolving.

**Upgrading old data: when in doubt, hide.** Old notes have no visibility. A requester's own messages are safe to keep public; anything else might be a work note, so it becomes internal. Hiding something that could have been shown is a small inconvenience; showing something that should have been hidden can't be undone.

**Defence in depth.** The rule is checked in three places: the domain function (unit tests), the API (403 / filtered query) and the database (`CHECK` refuses any other value).

### Verified
- `npm run lint` ✅ · `npm test` 147/147 (was 131) ✅ · `npm run build` ✅ · Playwright 9/9 in Chromium ✅
- Screenshots from the production build with demo data: agent view (desktop and 390 px, no horizontal scroll), requester view; no console errors
- Upgrade tested on a v0.3-shaped database (users table present) and a v0.2-shaped one (no users table); running it twice changes nothing

### Limits (documented, not hidden)
- A public reply doesn't count as the first response for the SLA; the first response is still the first move to In Progress. Counting the first public reply is a possible next step.
- Internal notes still update the ticket's `updatedAt`, which the requester can see.
- No notifications (email) for replies yet.

### Practice questions
1. Why filter internal notes in the SQL query instead of in the React component?
2. Why are staff notes internal by default? What would go wrong with the opposite default?
3. A resolution note is always shown to the requester. How does the UI stop an internal note leaking through a status change, and what does that cost?
4. When upgrading, how did you decide which old notes to hide? Why is "when in doubt, hide" the right call here?
5. Where is the rule enforced (UI, API, database), and why more than one place?
6. How would you change the SLA so that the first public reply counts as the first response?

---

## 2026-12-21 — v0.4 (b): knowledge base linked to resolutions

### Why
Agents kept solving the same problems from scratch, and requesters had no way to fix a common problem themselves. A knowledge base that is **linked to tickets** fixes both, and the links give the lead a number: how often a known fix was used.

### What was built

| Area | What | Files |
|---|---|---|
| Matching | Word normalisation, title 3 / symptoms 2 / steps 1, category bonus, suggestion threshold, ranking | `server/src/domain/knowledge.js` |
| Rules | Who reads, writes, archives and links articles; `linkArticles` in each ticket's permissions | `server/src/domain/permissions.js` |
| Database | `kb_articles` and `ticket_articles` tables (created on start-up for existing databases) | `server/src/db.js` |
| Storage | Create (optionally from a ticket, linked back), versioned edit, archive/restore, link/unlink with audit events in one transaction | `server/src/knowledgeRepository.js` |
| API | 10 endpoints under `/api/kb` and `/api/tickets/:id/articles` | `server/src/app.js` |
| Report | Share of resolved tickets with an article, top 5 articles | `server/src/reports.js`, `ReportsPage.jsx` |
| Dashboard | Knowledge base page (search, article, editor), Knowledge card on tickets, suggestions on the New ticket form | `client/src/pages/KnowledgePage.jsx`, `TicketPage.jsx`, `NewTicketPage.jsx`, `components/Knowledge.jsx` |
| Demo data | 7 fictional articles (one archived), linked to demo tickets | `server/src/seed.js`, `server/src/index.js` |
| Tests | +43 unit/component tests (218 total), +4 Playwright tests (15 total) | `server/tests/knowledge.test.js`, `client/tests/knowledge.test.jsx`, `e2e/knowledge.spec.js` |

### Key concepts

**Knowledge-centred support.** Service desks (ITIL calls it knowledge management) capture the fix at the moment a ticket is resolved, link it to the ticket, and reuse it. "Write an article from this ticket" starts from the ticket's description and resolution note, so capturing a fix takes a minute.

**Ticket deflection.** If a requester can fix a known problem from an article while typing the ticket title, the ticket is never raised. The New ticket form shows up to three matching public articles with their steps.

**Explainable matching.** Each article gets points for words found in its title (3), symptoms (2) and steps (1), plus 2 for the same category. A suggestion needs at least 3 points from words, so the category alone can't push a weak match onto the list. The words that matched are shown to the agent. It is deliberately simple: a small knowledge base doesn't need a search engine, and the rule fits in an interview answer.

**Many-to-many link table.** One article can be used on many tickets and one ticket can use several articles, so `ticket_articles (ticket_id, article_id)` has a composite primary key. That key also stops the same link being added twice.

**Audience = visibility again.** The same rule as internal notes: staff only by default, requester lists filtered in SQL, staff-only articles 404 for requesters, and a link event inherits the article's audience so a requester's timeline never shows a staff-only title.

**Archive, don't delete.** Deleting an article would break the history of tickets that used it. Archived articles stay linked but are never suggested.

### Verified today
- `npm run lint` clean · `npm test` 218/218 · `npm run build` OK · `npm run test:e2e` 15/15 in Chromium
- Demo data: the Wi-Fi, printer and "user not provisioned" tickets get the right article first; 2 of 3 resolved demo tickets have an article (66.7 %)
- A database created without the new tables keeps its tickets and gains the tables on start-up
- Screenshots taken from the production build at 1280 px and 390 px, no console errors

### Not done / limits
- No typo tolerance or synonyms; no full revision history (version number, author and time only); the CSV export doesn't include article links yet.

### Practice questions
1. Why link articles to tickets instead of just having a separate wiki?
2. Walk through how an article is scored for a ticket. Why does the category bonus not count towards the threshold?
3. Why is `ticket_articles` a separate table, and what does its primary key prevent?
4. How do you make sure a requester never sees a staff-only article, including on their ticket's timeline?
5. Why archive articles instead of deleting them?
6. When would you replace the JavaScript matching with full-text search, and what would you use?

---

## 2026-12-23 — v0.4 (c): PostgreSQL option (same code, two databases)

### What was built

| Area | What | Files |
|---|---|---|
| Storage interface | `openDatabase()` returns the same async `get` / `all` / `run` / `exec` / `transaction` / `isUniqueViolation` / `close` for SQLite and PostgreSQL; `DATABASE_URL` picks PostgreSQL, otherwise `DATABASE_FILE` (SQLite) | `server/src/db.js` |
| SQLite adapter | Schema and older-file upgrades moved here unchanged; one queue so a transaction never picks up another request's statement | `server/src/database/sqlite.js` |
| PostgreSQL adapter | `pg` pool; schema with identity columns, `timestamptz`, `CHECK` constraints, `lower()` unique indexes and an append-only trigger on `ticket_events`; `?` → `$1`; numbers and times converted to what SQLite returns | `server/src/database/postgres.js` |
| Repositories | Async; every change is one transaction that reads the ticket `FOR UPDATE` first; ticket creation and notes now also write their audit event in the same transaction | `ticketRepository.js`, `knowledgeRepository.js` |
| Portable SQL | `RETURNING id`, `lower()` instead of `COLLATE NOCASE`, quoted camelCase aliases, `hoursBetween()` instead of `julianday` | `auth.js`, `reports.js`, `exports.js`, `seed.js`, `app.js` |
| Server | Async routes; `/api/health` runs a query and reports the database; start-up log without the password; closes the pool on `SIGTERM` | `server/src/app.js`, `server/src/index.js` |
| Docker | `docker-compose.postgres.yml` (app + PostgreSQL 16 with a health check) | `docker-compose.postgres.yml` |
| Tests | Test helper opens SQLite or, with `TEST_DATABASE_URL`, a fresh PostgreSQL schema per test; +16 storage/concurrency tests (234 total; 5 PostgreSQL-only) | `server/tests/helpers.js`, `setup.js`, `database.test.js` |
| CI | `postgres` job: all server tests + all 15 browser tests on PostgreSQL 16; Docker job also smoke-tests the image on PostgreSQL (data in PostgreSQL, survives a restart, not seeded twice) | `.github/workflows/ci.yml` |

### Key concepts

**Why two databases.** SQLite is a file: perfect for a demo, a reviewer's laptop and the tests. An organisation would run PostgreSQL: several app instances can share it, the database team backs it up, and Power BI can refresh from it on a schedule. Supporting both with the same code shows the app isn't tied to one product.

**An adapter, not an ORM.** Each database gets a small adapter with the same five methods. The repositories still contain plain SQL that you can read, explain and paste into a BI tool. Only a few spellings changed so both databases accept them (`RETURNING id`, `lower(username) = lower(?)`, `AS "fromValue"`).

**Sync to async.** `node:sqlite` is synchronous, so before this change nothing could happen between reading a ticket and updating it. The `pg` driver is asynchronous: during an `await`, another request can run. That opens a classic race: two agents both read "Assigned", both move the ticket to "In Progress", and the audit trail gets two entries.

**Row locks.** On PostgreSQL each change runs in a transaction that starts with `SELECT … FROM tickets WHERE id = ? FOR UPDATE`. The second request waits until the first commits, then reads the new status, so the workflow rule rejects it with 409. On SQLite (no row locks, one shared connection) the adapter runs everything through one queue instead.

**Types.** PostgreSQL has real date/time columns (`timestamptz`); `pg` returns them as `Date` objects and `COUNT(*)` as a string (it's a 64-bit integer). The adapter converts both back to what SQLite gives (ISO strings and numbers), so the API's JSON is identical and the same tests pass on both.

**Constraints in the database.** The PostgreSQL schema refuses a status, priority or role the app would never write, and a trigger refuses any `UPDATE` of an audit entry. The API already validates input; the database is a second line of defence against a bug or a manual SQL fix.

### Verified today
- `npm run lint` clean · `npm test` 229 passed + 5 PostgreSQL-only skipped (234) · `npm run build` OK
- On local PostgreSQL 16: `TEST_DATABASE_URL=… npm run test:server` 182/182 (all server tests) · `DATABASE_URL=… npm run test:e2e` 15/15 in Chromium (the demo data was in PostgreSQL afterwards)
- Without `FOR UPDATE`, the parallel-notes test fails on PostgreSQL (a lost `updated_at`); without the SQLite queue, the open-transaction test fails. The two-identical-status-changes test passed even without the lock in local runs (the requests didn't overlap closely enough), so it guards the rule but doesn't prove the lock by itself.
- `npm run seed`, `npm run create-user` (and a duplicate username in different case → refused) and the server against PostgreSQL by hand; `SIGTERM` closes the pool and the process exits.
- A SQLite file created by `main`'s code opens with the new code, keeps its data and isn't re-seeded (the live demo's situation).
- Not verified locally: the Docker images (Docker Hub is blocked in this environment); covered by the CI `docker` job.

### Not done / limits
- Each table is defined twice (SQLite and PostgreSQL schemas); CI running the full suite on both is the guard against drift. The next schema change should introduce numbered migrations.
- No data copy from an existing SQLite file to PostgreSQL (fresh databases only).
- The Render demo stays on SQLite; moving it to PostgreSQL is a hosting decision.

### Practice questions
1. Why support both SQLite and PostgreSQL instead of picking one? When would you choose each?
2. What changed when the database calls became asynchronous, and what race condition did that create?
3. What does `SELECT … FOR UPDATE` do, and when is the lock released?
4. SQLite has no row locks. How does the app keep its transactions safe there?
5. Why convert PostgreSQL's `timestamptz` and `bigint` values in the adapter instead of in each repository?
6. The API already validates input. Why add `CHECK` constraints and an append-only trigger in the database as well?
