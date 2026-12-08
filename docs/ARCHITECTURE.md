# Architecture

## Overview

A single Node.js service exposes a REST API and serves a React single-page dashboard. Data lives in SQLite. Business rules (priority, SLA, workflow) are plain functions with no framework dependencies, so they are easy to test and to explain.

```mermaid
flowchart LR
  subgraph Browser
    UI[React dashboard<br/>Queue · Ticket · New · Reports]
  end
  subgraph Node["Node.js service (Express 5)"]
    R[Routes + Zod validation<br/>app.js]
    TR[Ticket repository<br/>ticketRepository.js]
    RP[Reports<br/>reports.js]
    D[Domain rules<br/>sla.js · workflow.js]
  end
  DB[(SQLite<br/>tickets · ticket_events)]

  UI -- "fetch /api/*  (X-Agent header)" --> R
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
| Domain | `server/src/domain/sla.js`, `workflow.js` | Priority matrix, SLA targets, breach logic, allowed status transitions. Pure functions. |
| Data access | `server/src/ticketRepository.js`, `reports.js`, `db.js` | All SQL. Parameterised queries only. Writes an audit event for every change. |
| HTTP | `server/src/app.js` | Routes, Zod validation, error handling (`TicketError` → status code, everything else → generic 500). |
| UI | `client/src/` | Pages for queue, ticket detail, new ticket and reports. `api.js` wraps fetch; `sla.js` computes countdown state. |

## Data model

```mermaid
erDiagram
  tickets ||--o{ ticket_events : "has"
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
  }
```

Indexes: `tickets(status)`, `tickets(priority)`, `ticket_events(ticket_id)`.

## Request flow: resolving a ticket

1. The dashboard shows only the buttons in `ticket.allowedNextStatuses` (from `workflow.js`).
2. `PATCH /api/tickets/:id/status` with `{ status: "Resolved", note }` and an `X-Agent` header.
3. Zod validates the body. The repository checks the transition is allowed (otherwise `409`) and that a note exists (otherwise `400`).
4. The ticket row is updated (`resolved_at`, `updated_at`) and a `status_change` event is appended with the actor and note.
5. The dashboard reloads the ticket and its audit trail.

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
- **"At risk"** is measured against the SLA target itself (`due − created − sla_paused_ms`), not the target plus hold time.
- **Upgrading older databases.** `migrate()` in `db.js` runs on start-up. If the pause columns are missing (a v0.2 database), it adds them in a transaction and replays each ticket's status changes (`holdTimeFromHistory`) to credit holds that already happened and to mark tickets currently on hold. It is a no-op once the columns exist.
- **Average resolution time** in the report is still calendar time (including holds); `slaPausedHours` reports the total time on hold separately.

## Key decisions

| Decision | Why | Trade-off / next step |
|---|---|---|
| Priority derived from impact × urgency | Consistent triage between agents; mirrors ITIL practice | Matrix is hard-coded; could move to configuration |
| SLA due dates stored at creation | Changing SLA targets later doesn't rewrite history | Clock runs 24/7 — business-hours clock is on the roadmap |
| On Hold pauses the clock by moving the stored deadline on resume | One deadline column for reports; resolved tickets keep a fixed answer; the audit trail shows each move | Two extra columns to keep consistent, so status changes now run in a transaction |
| Schema upgrade in code (`migrate()`), replayed from the audit trail | The live demo and local databases keep working without a manual step | No migration tool yet; a numbered-migration approach (like Flyway) fits once PostgreSQL arrives |
| Append-only audit table | Who-did-what-when is required for escalations and SLA reviews | Grows over time; would need archiving at scale |
| SQLite via built-in `node:sqlite` | Zero setup for reviewers; real SQL for reporting | Single-writer; PostgreSQL is the next step for multi-user deployments |
| Injected clock (`now()`) | Tests can simulate hours passing in milliseconds | Slightly more plumbing in the repository |
| No chart library | The report only needs bar charts of counts; keeps the bundle small | Richer analytics would justify a library or Power BI export |
| `X-Agent` header instead of auth | Keeps v0.2 focused on the workflow | Authentication and roles are the v0.3 milestone |

## Testing strategy

- **Domain tests** — every priority combination, SLA due-date maths, breach edge cases, allowed/blocked transitions.
- **SLA pause tests** — clock frozen on hold, deadline moved by the exact hold time, several holds add up, breach before a hold stays a breach, hold reason required, report counts, and upgrading a v0.2 database (`server/tests/slaPause.test.js`).
- **API tests (Supertest)** — full ticket lifecycle against an in-memory database with a controllable clock, validation errors, 404/409 paths, report numbers.
- **Seed test** — demo data follows the same workflow rules as real use.
- **Component tests (React Testing Library)** — queue rendering and filtering, only-allowed actions on the ticket page, resolution note requirement, live priority preview on the create form. `fetch` is mocked.
- **CI** — lint, tests and build on every push/PR, then a Docker build and container smoke test.
