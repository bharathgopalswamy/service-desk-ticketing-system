import { expect, expectNoHorizontalScroll, signInAs, test } from "./fixtures.js";

test("an agent links a suggested article; the requester sees it on their ticket", async ({ page }) => {
  // Demo ticket 1 (Wi-Fi down, Taylor's) is assigned to Priya.
  await signInAs(page, "Priya Nair");
  await page.goto("/#/tickets/1");
  const card = page.getByTestId("knowledge-card");
  const suggested = card.getByRole("list", { name: "Suggested articles" });
  await expect(suggested).toContainText("Laptop can't see or join the office Wi-Fi");
  await expect(suggested).toContainText("matched: wifi");

  await suggested.getByRole("button", { name: /Link article: Laptop can't see/ }).click();
  await expect(card.getByRole("list", { name: "Linked articles" })).toContainText("Laptop can't see or join the office Wi-Fi");
  await expect(page.locator(".timeline li").last()).toContainText("Knowledge article linked: Laptop can't see or join the office Wi-Fi");
  await page.getByRole("button", { name: "Sign out" }).click();

  await signInAs(page, "Taylor Reid");
  await page.goto("/#/tickets/1");
  await expect(page.getByRole("heading", { name: "Articles for this problem" })).toBeVisible();
  await page.getByRole("link", { name: "Laptop can't see or join the office Wi-Fi" }).click();
  await expect(page.getByTestId("article-resolution")).toContainText("Forget the office network");
  // Staff-only articles are not in a requester's knowledge base, even by address.
  await page.getByRole("link", { name: "Knowledge base" }).click();
  await expect(page.getByRole("list", { name: "Articles" })).not.toContainText("Excel crashes");
  expect((await page.request.get("/api/kb/articles/2")).status()).toBe(404);
});

test("a requester gets matching articles while raising a ticket", async ({ page }) => {
  await signInAs(page, "Taylor Reid");
  await page.getByRole("link", { name: "New ticket" }).click();
  await page.getByLabel("Title").fill("Printer keeps jamming");
  const box = page.getByTestId("kb-suggestions");
  await expect(box).toContainText("Printer jams again and again");
  await box.getByText("Printer jams again and again").click();
  await expect(box).toContainText("Load paper from a new pack");
  // Internal articles never appear here.
  await page.getByLabel("Title").fill("Excel crashes opening workbook");
  await expect(page.getByTestId("kb-suggestions")).toHaveCount(0);
});

test("an agent writes an article from a resolved ticket, and it is linked back", async ({ page }) => {
  // Demo ticket 3 (Excel crash) is resolved; write a second, public article from it.
  await signInAs(page, "Priya Nair");
  await page.goto("/#/tickets/3");
  await page.getByRole("link", { name: "Write an article from this ticket" }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Excel crashes when opening the monthly enrolment report");
  await expect(page.getByLabel(/How to fix it/)).toHaveValue("Repaired Office install and disabled a conflicting add-in.");

  await page.getByLabel("Title").fill("Excel closes when you open a report with macros");
  await page.getByRole("radio", { name: /Everyone/ }).check();
  await page.getByRole("button", { name: "Publish article" }).click();
  await expect(page.getByRole("heading", { name: "Excel closes when you open a report with macros" })).toBeVisible();
  await expect(page.getByText("Ticket #3")).toBeVisible();

  await page.getByRole("link", { name: "Ticket #3" }).click();
  await expect(page.getByRole("list", { name: "Linked articles" })).toContainText("Excel closes when you open a report with macros");
});

test("the lead archives an article and sees knowledge use in the report; pages fit a phone", async ({ page }) => {
  await signInAs(page, "Sam Okafor");
  await page.getByRole("link", { name: "Knowledge base" }).click();
  await page.getByRole("searchbox").fill("printer");
  await page.getByRole("button", { name: "Printer jams again and again" }).click();
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByText(/This article is archived/)).toBeVisible();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("button", { name: "Archive" })).toBeVisible();

  await page.getByRole("link", { name: "Reports" }).click();
  await expect(page.getByTestId("knowledge-report")).toContainText("Resolved with an article");

  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/#/kb", "/#/kb/3", "/#/tickets/1", "/#/kb/new"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoHorizontalScroll(page);
  }
});
