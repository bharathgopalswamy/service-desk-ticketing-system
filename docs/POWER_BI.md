# Reporting in Power BI (or Excel)

The Reports page shows a fixed set of numbers. A support lead usually wants more: trends by week, breaches by category, workload per agent, reopen rates. Instead of building every chart into the app, the app exports two clean CSV files that a BI tool can model.

This guide describes the files and a report you can build from them. **The repository does not include a `.pbix` file.** The measures below are written against the export columns; the matching figures (breaches, open tickets, compliance, average resolution time, counts by priority and status) are checked by automated tests against the app's own Reports page (`server/tests/exports.test.js`), so a report built this way should show the same numbers as the app.

## 1. Get the files

Signed in as an agent or team lead: **Reports → Export data**. Leave the dates empty for everything, or choose "Raised from / to" (local desk dates, Halifax).

| File | One row per | Joins on |
|---|---|---|
| `service-desk-tickets.csv` | ticket | `ticket_id` |
| `service-desk-ticket-events.csv` | audit-trail event (created, assigned, status change, comment, SLA paused/resumed) | `ticket_id` |

The events file contains the events **of the tickets in the tickets file**, so every event has its ticket and the relationship never has orphans.

Or from the API (staff session cookie):

```bash
curl -c jar -H "Content-Type: application/json" -d '{"username":"team.lead","password":"demo1234"}' localhost:4000/api/auth/login
curl -b jar -OJ "localhost:4000/api/exports/tickets.csv?from=2026-12-01&to=2026-12-31"
curl -b jar -OJ "localhost:4000/api/exports/ticket-events.csv?from=2026-12-01&to=2026-12-31"
```

Format: UTF-8 with a byte-order mark (so Excel shows accents correctly), comma-separated, RFC 4180 quoting, CRLF line endings. Text that starts with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'`, so a ticket title can never run as a spreadsheet formula.

## 2. Columns

### Tickets

| Column | Type | Meaning |
|---|---|---|
| `ticket_id` | whole number | Ticket number (key) |
| `title` | text | Short title (the description is not exported) |
| `category`, `priority`, `impact`, `urgency`, `status` | text | As in the app; priority is P1–P4 |
| `is_open` | 0/1 | 1 unless Resolved or Closed |
| `assignee` | text | Agent's username, empty if unassigned |
| `sla_calendar` | text | `24x7` or `business` (which hours count) |
| `created_at`, `first_response_at`, `resolved_at` | date/time (UTC) | Empty if it hasn't happened |
| `created_date_local` | date | The desk's local date the ticket was raised (use this for daily/weekly charts) |
| `response_target_hours`, `resolve_target_hours` | decimal | SLA targets, in hours of the ticket's calendar |
| `response_due_at`, `resolve_due_at` | date/time (UTC) | Deadlines; `resolve_due_at` already includes time moved by holds |
| `response_sla` | text | `Met`, `Missed` or `Pending` |
| `resolution_sla` | text | `Met`, `Breached` (resolved late, or open past the deadline), `On track` or `Paused` (on hold) |
| `is_breached` | 0/1 | 1 when `resolution_sla` is `Breached` |
| `resolution_hours` | decimal | Wall-clock hours from creation to resolution |
| `sla_paused_hours` | decimal | Wall-clock time of finished holds |
| `on_hold_since` | date/time (UTC) | Start of the current hold, if on hold |
| `reopen_count` | whole number | Times moved from Resolved back to In Progress |

`resolution_sla` and `is_breached` are calculated **when the file is exported** (an open ticket can become breached later). Note the export time if you compare files.

### Ticket events

| Column | Type | Meaning |
|---|---|---|
| `event_id` | whole number | Key, in the order events happened |
| `ticket_id` | whole number | Ticket the event belongs to |
| `event_type` | text | `created`, `assigned`, `status_change`, `comment`, `sla_paused`, `sla_resumed` |
| `from_value`, `to_value` | text | e.g. status `Resolved` → `In Progress`, or old → new assignee |
| `actor` | text | Staff username; empty when a requester did it |
| `actor_role` | text | `agent`, `lead` or `requester` |
| `created_at` | date/time (UTC) | When it happened |
| `created_date_local` | date | Desk's local date |

**Not exported, on purpose:** requester email addresses, ticket descriptions, comment and note text, and requesters' usernames. A report needs counts and times, not personal details. Anyone who needs the details can open the ticket by its id in the app, where access is checked.

## 3. Load and model (Power BI Desktop)

1. **Get data → Text/CSV →** `service-desk-tickets.csv` → **Transform Data**. Check the types (Power Query usually detects them): whole numbers for ids and 0/1 flags, decimal for hours, **Date/Time/Timezone** for the `_at` columns, **Date** for `created_date_local`. Rename the query `Tickets`.
2. Repeat for `service-desk-ticket-events.csv` → query `Events`.
3. Add a date table (Modeling → New table):

   ```DAX
   Dates =
   ADDCOLUMNS (
       CALENDAR ( MIN ( Tickets[created_date_local] ), MAX ( Tickets[created_date_local] ) ),
       "Week starting", [Date] - WEEKDAY ( [Date], 3 ),
       "Month", FORMAT ( [Date], "yyyy-mm" )
   )
   ```

4. Relationships (Model view):
   - `Tickets[ticket_id]` 1 → * `Events[ticket_id]` (single direction, Tickets filters Events)
   - `Dates[Date]` 1 → * `Tickets[created_date_local]`

```mermaid
erDiagram
    Dates ||--o{ Tickets : "created_date_local"
    Tickets ||--o{ Events : "ticket_id"
    Tickets {
        int ticket_id PK
        text priority
        text status
        int is_breached
        decimal resolution_hours
    }
    Events {
        int event_id PK
        int ticket_id FK
        text event_type
        text actor_role
    }
```

## 4. Measures

Create these in the `Tickets` table:

```DAX
Tickets = COUNTROWS ( Tickets )

Open tickets = CALCULATE ( [Tickets], Tickets[is_open] = 1 )

SLA breaches = SUM ( Tickets[is_breached] )

Resolved tickets = CALCULATE ( [Tickets], NOT ISBLANK ( Tickets[resolved_at] ) )

Resolved on time = CALCULATE ( [Tickets], Tickets[resolution_sla] = "Met" )

SLA compliance % = DIVIDE ( [Resolved on time], [Resolved tickets] )

Avg resolution hours = AVERAGE ( Tickets[resolution_hours] )

Response SLA met % =
DIVIDE (
    CALCULATE ( [Tickets], Tickets[response_sla] = "Met" ),
    CALCULATE ( [Tickets], Tickets[response_sla] <> "Pending" )
)

Reopen rate % = DIVIDE ( CALCULATE ( [Tickets], Tickets[reopen_count] > 0 ), [Resolved tickets] )

Hours on hold = SUM ( Tickets[sla_paused_hours] )
```

And in `Events`, for workload:

```DAX
Status changes by staff =
CALCULATE ( COUNTROWS ( Events ), Events[event_type] = "status_change", Events[actor_role] <> "requester" )
```

`SLA compliance %`, `SLA breaches`, `Open tickets` and `Avg resolution hours` are the same definitions the app's Reports page uses (format the percentages as %, one decimal).

## 5. Suggested report page

| Visual | Fields |
|---|---|
| Cards | Open tickets · SLA breaches · SLA compliance % · Avg resolution hours |
| Clustered column | `Dates[Week starting]` × Tickets, legend `priority` |
| Bar | `category` × SLA breaches |
| Table | `assignee`, Open tickets, SLA breaches, Avg resolution hours |
| Matrix | `priority` rows × `resolution_sla` columns, Tickets |
| Slicers | `Dates[Date]` (between), `priority`, `category`, `sla_calendar` |

Refresh: export new files, overwrite the old ones in the same folder, and press **Refresh**. A scheduled refresh would need the API to be reachable from Power BI (gateway or a hosted database); that is part of the PostgreSQL option on the roadmap, not built yet.

## Excel

**Data → From Text/CSV**, load both files, then use **PivotTables** (e.g. rows `priority`, values Sum of `is_breached` and Count of `ticket_id`). For compliance: resolved tickets with `resolution_sla` = Met ÷ all rows with a `resolved_at`.
