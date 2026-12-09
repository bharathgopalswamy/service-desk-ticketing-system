import { expect, expectNoHorizontalScroll, raiseTicket, signInAs, test } from "./fixtures.js";

test.describe("sign-in", () => {
  test.use({ allowedErrors: [/status of 401/] });

  test("a wrong password is refused with a clear message", async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Username").fill("priya.n");
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("Incorrect username or password.");
  });

  test("signing out ends the session", async ({ page }) => {
    await signInAs(page, "Priya Nair");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    // The old cookie no longer works.
    const res = await page.request.get("/api/tickets");
    expect(res.status()).toBe(401);
  });
});

test("a requester sees only their own tickets and can raise and reply", async ({ page }) => {
  await signInAs(page, "Taylor Reid");
  await expect(page.getByRole("heading", { name: "My tickets" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Reports" })).toHaveCount(0);
  // Taylor's two open demo tickets; the shared mailbox ticket is resolved.
  await expect(page.locator("table.queue tbody tr")).toHaveCount(2);
  await expect(page.getByText("Printer jams on every second page in Library")).toHaveCount(0);

  const id = await raiseTicket(page, { title: "Projector in room 204 shows no signal" });
  await expect(page.getByText("taylor.reid@example.edu")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Move to/ })).toHaveCount(0);

  await page.getByLabel("Message to the service desk").fill("It started after the room was rewired.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.locator(".timeline")).toContainText("It started after the room was rewired.");
  await expect(page.locator(".timeline")).toContainText("taylor.reid");

  // The API refuses what the screen doesn't offer.
  expect((await page.request.get("/api/reports/summary")).status()).toBe(403);
  expect((await page.request.patch(`/api/tickets/${id}/status`, { data: { status: "Assigned" } })).status()).toBe(403);
  // Another person's ticket is "not found".
  const all = await (await page.request.get("/api/tickets")).json();
  const notMine = 7; // printer ticket from the library
  expect(all.map((t) => t.id)).not.toContain(notMine);
  expect((await page.request.get(`/api/tickets/${notMine}`)).status()).toBe(404);
});

test("an agent takes a new ticket, works it, and can't change a colleague's", async ({ page }) => {
  await signInAs(page, "Priya Nair");
  await expect(page.getByRole("heading", { name: "Ticket queue" })).toBeVisible();
  const id = await raiseTicket(page, { title: "Keyboard missing keys at front desk", requesterEmail: "reception@example.edu" });

  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.locator(".detail-grid")).toContainText("priya.n");
  await page.getByRole("button", { name: "Move to In Progress" }).click();
  await expect(page.locator(".meta-row")).toContainText("In Progress");

  // Marcus's ticket (the new hire login, on hold): no status buttons, and an explanation.
  await page.goto("/#/tickets/2");
  await expect(page.getByText("Only marcus.l (the assigned agent) or a team lead can change the status.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Move to/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Assign to me" })).toHaveCount(0);

  await page.getByRole("link", { name: "Queue" }).click();
  await page.getByLabel("Assigned to me").check();
  await expect(page.locator("table.queue tbody")).toContainText("Keyboard missing keys at front desk");
  await expect(page.locator("table.queue tbody")).not.toContainText("New hire cannot log in");
  expect(id).toBeGreaterThan(8);
});

test("a lead reassigns a ticket from the staff list and sees reports", async ({ page }) => {
  await signInAs(page, "Sam Okafor");
  await page.goto("/#/tickets/7"); // library printer, assigned to jordan.k
  await page.getByLabel("Assign to").selectOption("marcus.l");
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(page.locator(".timeline")).toContainText("Assigned to marcus.l (was jordan.k)");
  await expect(page.locator(".timeline li").last()).toContainText("team.lead");

  await page.getByRole("link", { name: "Reports" }).click();
  await expect(page.getByRole("heading", { name: /report/i }).first()).toBeVisible();
});

test.describe("phone width (390 px)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const [who, pages] of [
    ["Taylor Reid", ["/#/queue", "/#/new", "/#/tickets/1"]],
    ["Sam Okafor", ["/#/queue", "/#/new", "/#/reports", "/#/tickets/1", "/#/tickets/2"]],
  ]) {
    test(`no horizontal scrolling for ${who}`, async ({ page }) => {
      await page.goto("/");
      await expectNoHorizontalScroll(page); // sign-in page
      await signInAs(page, who);
      for (const path of pages) {
        await page.goto(path);
        await expect(page.locator("main.content h1").first()).toBeVisible();
        await expectNoHorizontalScroll(page);
      }
    });
  }
});
