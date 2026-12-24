import path from "path";
import { createApp } from "./app.js";
import { databaseTarget, describeTarget, openDatabase } from "./db.js";
import { DEMO_PASSWORD, DEMO_USERS, seed, seedKnowledge, seedUsers } from "./seed.js";

const port = Number(process.env.PORT) || 4000;
// PostgreSQL when DATABASE_URL is set, otherwise a SQLite file (DATABASE_FILE).
const target = databaseTarget();
const db = await openDatabase(target);
console.log(`Database: ${describeTarget(target)}`);

const count = async (table) => (await db.get(`SELECT COUNT(*) AS n FROM ${table}`)).n;

// Optional demo data on first start (used by Docker Compose and the live demo).
// Tickets, accounts and articles are checked separately, so a database from
// before sign-in (or the knowledge base) existed gets those too.
const demoMode = process.env.SEED_DEMO === "true";
if (demoMode) {
  if ((await count("tickets")) === 0) console.log(`Seeded ${await seed(db)} demo tickets.`);
  if ((await count("users")) === 0) console.log(`Created ${await seedUsers(db)} demo accounts.`);
  if ((await count("kb_articles")) === 0) console.log(`Added ${await seedKnowledge(db)} demo knowledge articles.`);
} else if ((await count("users")) === 0) {
  console.log("No user accounts yet. Create one with: npm run create-user -- --username <name> --email <email> --role lead");
}

const clientDist = path.resolve(process.cwd(), "client/dist");

const demoAccounts = demoMode ? { password: DEMO_PASSWORD, usernames: DEMO_USERS.map((u) => u.username) } : null;

const server = createApp({ db, clientDist, demoAccounts }).listen(port, () => {
  console.log(`Service desk running on http://localhost:${port}`);
});

// Docker and Render send SIGTERM before stopping the container: finish open
// requests, then close the database (for PostgreSQL, its connection pool).
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  });
}
