import fs from "node:fs/promises";
import { expect, expectNoHorizontalScroll, signInAs, test } from "./fixtures.js";

/** Clicks a download link and returns the saved file's text. */
async function download(page, linkName) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: linkName }).click(),
  ]);
  return { name: file.suggestedFilename(), text: await fs.readFile(await file.path(), "utf8") };
}

test("a team lead downloads the CSV exports from the Reports page", async ({ page }) => {
  await signInAs(page, "Sam Okafor");
  await page.getByRole("link", { name: "Reports" }).click();
  await expect(page.getByRole("heading", { name: "Export data" })).toBeVisible();
  const total = Number(await page.locator(".stat", { hasText: "Total tickets" }).locator(".stat-value").innerText());

  const tickets = await download(page, "Tickets (CSV)");
  expect(tickets.name).toBe("service-desk-tickets.csv");
  const lines = tickets.text.replace(/^\uFEFF/, "").trim().split("\r\n");
  expect(lines[0]).toMatch(/^ticket_id,title,category,priority,/);
  expect(lines).toHaveLength(total + 1); // header + one row per ticket, same as the report
  expect(tickets.text).not.toContain("@example.edu");

  const events = await download(page, "Ticket events (CSV)");
  expect(events.name).toBe("service-desk-ticket-events.csv");
  expect(events.text.replace(/^\uFEFF/, "")).toMatch(/^event_id,ticket_id,event_type,/);

  // A date range is added to the file name.
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Halifax" });
  await page.getByLabel("Raised from").fill(today);
  const ranged = await download(page, "Tickets (CSV)");
  expect(ranged.name).toBe(`service-desk-tickets-${today}-to-latest.csv`);
});

test("the Reports page with exports fits a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, "Priya Nair");
  await page.getByRole("link", { name: "Reports" }).click();
  await expect(page.getByRole("link", { name: "Tickets (CSV)" })).toBeVisible();
  await expectNoHorizontalScroll(page);
});
