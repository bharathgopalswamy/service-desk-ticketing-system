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
