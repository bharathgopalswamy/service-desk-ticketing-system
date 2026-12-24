import { defineConfig, devices } from "@playwright/test";

// Browser tests run the real server (production build, demo data, in-memory
// database) exactly as Docker and the live demo do. See e2e/README.md.
const PORT = 4173;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  // One shared server and database: run tests one at a time so they can't
  // change each other's tickets mid-test.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "en-CA",
    timezoneId: "America/Halifax",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run build && node --no-warnings server/src/index.js",
    url: `http://localhost:${PORT}/api/health`,
    // With DATABASE_URL set (an empty PostgreSQL database), the server uses it
    // instead of the in-memory SQLite file; CI runs the suite both ways.
    env: {
      PORT: String(PORT), SEED_DEMO: "true", DATABASE_FILE: ":memory:",
      ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
    },
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
