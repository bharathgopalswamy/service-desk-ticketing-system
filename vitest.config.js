import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  test: {
    projects: [
      {
        extends: false,
        test: {
          name: "server",
          include: ["server/tests/**/*.test.js"],
          environment: "node",
          setupFiles: ["server/tests/setup.js"],
          // On PostgreSQL each test file opens its own connections; keep the
          // number of parallel files modest so the server isn't overwhelmed.
          ...(process.env.TEST_DATABASE_URL ? { maxWorkers: 4 } : {}),
        },
      },
      {
        extends: false,
        plugins: [react()],
        test: {
          name: "client",
          include: ["client/tests/**/*.test.jsx"],
          environment: "jsdom",
          setupFiles: ["client/tests/setup.js"],
        },
      },
    ],
  },
});
