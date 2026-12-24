# Browser tests (Playwright)

`npm run test:e2e` builds the dashboard, starts the real server with demo data on an in-memory database (port 4173), and drives it in Chromium. With `DATABASE_URL` set (postgres://…, an empty database), the same server runs on PostgreSQL instead; CI runs the suite both ways.

| Test | What it proves |
|---|---|
| Wrong password | The sign-in page shows the server's message |
| Sign out | The old session cookie stops working (API answers 401) |
| Requester | Sees only their own tickets, no Reports link, raises a ticket without an email field, can reply; the API refuses reports (403), status changes (403) and other people's tickets (404) |
| Agent | Takes a new ticket ("Assign to me") and works it; on a colleague's ticket gets no status buttons and an explanation; "Assigned to me" filter |
| Lead | Reassigns from the staff drop-down; the audit trail names the lead; Reports open |
| Internal notes | An agent adds an internal note (status buttons wait while it's typed) and a reply on demo ticket 1; signed in as the requester, the reply is there and the internal note is in neither the page nor the API answer; the API refuses a requester's internal note (403) |
| Knowledge base | An agent links the suggested Wi-Fi article on demo ticket 1 (audit trail updated); the requester sees it on their ticket and can open it, but staff-only articles are absent and answer 404. A requester typing "Printer keeps jamming" gets the printer article with its steps, and nothing for an internal-only problem. An agent writes an article from resolved demo ticket 3 (pre-filled) and it is linked back. The lead archives and restores an article and sees the report; knowledge pages fit 390 px |
| Phone width | 390 px: no horizontal page scroll on the sign-in page and every page, for a requester and a lead |

Every test fails if the browser logs a console error, unless the test lists it as expected (the 401 Chrome logs for a wrong password).

Tests run one at a time (`workers: 1`) because they share one server and database. Tests that change data create their own ticket, except the lead test, which reassigns demo ticket 7, the notes test, which adds two notes to demo ticket 1, and the knowledge tests, which link an article to demo ticket 1 and add one article from demo ticket 3.

Locally the browser comes from `@playwright/test` (pinned to 1.63.0); CI installs Chromium with `npx playwright install --with-deps chromium`.
