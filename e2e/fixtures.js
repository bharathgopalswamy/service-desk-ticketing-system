import { expect, test as base } from "@playwright/test";

/**
 * Every test fails if the page logs a console error or throws, unless the
 * test says it expects one (e.g. the 401 from a wrong password, which
 * Chrome always logs as a failed request).
 */
export const test = base.extend({
  allowedErrors: [[], { option: true }],
  errors: [
    async ({ page, allowedErrors }, use) => {
      const errors = [];
      page.on("console", (m) => {
        if (m.type() === "error" && !allowedErrors.some((re) => re.test(m.text()))) errors.push(`console: ${m.text()}`);
      });
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      await use(errors);
      expect(errors, "no console errors or uncaught exceptions").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** Signs in with one of the demo-account buttons on the sign-in page. */
export async function signInAs(page, displayName) {
  await page.goto("/");
  await page.getByRole("button", { name: `Sign in as ${displayName}` }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

/** Raises a ticket through the form and returns its id (from the URL). */
export async function raiseTicket(page, { title, requesterEmail }) {
  await page.getByRole("link", { name: "New ticket" }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Description").fill("Raised by the browser tests with fictional details.");
  if (requesterEmail) await page.getByLabel("Requester email").fill(requesterEmail);
  await page.getByRole("button", { name: "Create ticket" }).click();
  await expect(page.getByRole("heading", { name: new RegExp(title) })).toBeVisible();
  return Number(page.url().split("/").pop());
}

/** Fails if the page is wider than the window (horizontal scrolling on a phone). */
export async function expectNoHorizontalScroll(page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth, "page width").toBeLessThanOrEqual(innerWidth);
}
