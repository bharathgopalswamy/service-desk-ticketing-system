import { expect, signInAs, test } from "./fixtures.js";

// Business-hours SLAs: the ticket page says which hours count. The demo data
// is created relative to the time the server starts, so these checks don't
// depend on the time of day the tests run.
test("each ticket shows which hours count towards its SLA", async ({ page }) => {
  await signInAs(page, "Sam Okafor");

  // Demo ticket 1 is a P1 (Wi-Fi down): major incidents run 24×7.
  await page.goto("/#/tickets/1");
  const details = page.locator(".detail-grid");
  await expect(details).toContainText("SLA hours");
  await expect(details).toContainText("24×7 (major incident: every hour counts)");

  // Demo ticket 8 is a P4 (shared drive permission): business hours.
  await page.goto("/#/tickets/8");
  await expect(details).toContainText("Business hours: Mon–Fri 08:00–17:00 (America/Halifax), closed on 24 holidays");

  // The dashboard got the calendars from the API, the same ones the server uses.
  const meta = await (await page.request.get("/api/meta")).json();
  expect(meta.sla.priorityCalendar.P1).toBe("24x7");
  expect(meta.sla.calendars.business.timeZone).toBe("America/Halifax");
});
