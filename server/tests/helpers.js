import request from "supertest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createAuth } from "../src/auth.js";

export const PASSWORD = "correct-horse-1";

// One account per role, plus a second agent and a second requester.
export const USERS = {
  lead: { username: "team.lead", displayName: "Team Lead", email: "lead@example.com", role: "lead" },
  priya: { username: "priya.n", displayName: "Priya", email: "priya@example.com", role: "agent" },
  marcus: { username: "marcus.l", displayName: "Marcus", email: "marcus@example.com", role: "agent" },
  jane: { username: "jane", displayName: "Jane", email: "jane@example.com", role: "requester" },
  omar: { username: "omar", displayName: "Omar", email: "omar@example.com", role: "requester" },
};

/**
 * A fresh app on an in-memory database with the test users, and a signed-in
 * Supertest agent (keeps the session cookie) for each of them.
 * Low scrypt cost keeps the tests fast; production uses the default.
 * Sessions last 30 days here because SLA tests move the clock forward by
 * days; auth.test.js checks the real 8-hour limit.
 * slaPolicy defaults to the app's (P1 24×7, P2–P4 business hours).
 */
export async function setup({ now, sessionHours = 24 * 30, slaPolicy } = {}) {
  const db = openDatabase(":memory:");
  const auth = createAuth(db, { now });
  for (const user of Object.values(USERS)) await auth.createUser({ ...user, password: PASSWORD }, { cost: 1024 });
  const app = createApp({ db, now, sessionHours, slaPolicy });

  const as = {};
  for (const [key, user] of Object.entries(USERS)) {
    as[key] = request.agent(app);
    const res = await as[key].post("/api/auth/login").send({ username: user.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed for ${user.username}: ${res.status}`);
  }
  return { db, app, as };
}
