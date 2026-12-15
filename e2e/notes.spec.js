import { expect, signInAs, test } from "./fixtures.js";

const INTERNAL = "Switch stack 2 is rebooting; checking with the network team (case NET-4471).";
const REPLY = "Engineers are on site. We expect an update within the hour.";

test("an internal note stays with staff; a reply reaches the requester", async ({ page }) => {
  // Priya works Taylor's Wi-Fi ticket (demo ticket 1, assigned to her).
  await signInAs(page, "Priya Nair");
  await page.goto("/#/tickets/1");
  await expect(page.getByRole("radio", { name: /Internal note/ })).toBeChecked();

  await page.getByLabel(/^Note/).fill(INTERNAL);
  // A status note would be shown to the requester, so status buttons wait.
  await expect(page.getByRole("button", { name: "Move to Resolved" })).toBeDisabled();
  await page.getByRole("button", { name: "Add internal note" }).click();
  await expect(page.locator(".timeline li.internal").last()).toContainText(INTERNAL);
  await expect(page.locator(".timeline li.internal").last()).toContainText("Staff only");

  await page.getByRole("radio", { name: /Reply to requester/ }).check();
  await page.getByLabel(/^Note/).fill(REPLY);
  await page.getByRole("button", { name: "Send reply to requester" }).click();
  await expect(page.locator(".timeline li").last()).toContainText(REPLY);

  await page.getByRole("button", { name: "Sign out" }).click();

  // Taylor sees the reply, not the internal note, on screen or through the API.
  await signInAs(page, "Taylor Reid");
  await page.goto("/#/tickets/1");
  await expect(page.locator(".timeline")).toContainText(REPLY);
  await expect(page.locator(".timeline")).not.toContainText("NET-4471");
  await expect(page.getByRole("radio")).toHaveCount(0);
  const history = await (await page.request.get("/api/tickets/1/history")).json();
  expect(JSON.stringify(history)).not.toContain("NET-4471");
  expect((await page.request.post("/api/tickets/1/comments", { data: { note: "x", visibility: "internal" } })).status()).toBe(403);
});
