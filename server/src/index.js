import path from "path";
import { createApp } from "./app.js";
import { openDatabase } from "./db.js";
import { DEMO_PASSWORD, DEMO_USERS, seed, seedKnowledge, seedUsers } from "./seed.js";

const port = Number(process.env.PORT) || 4000;
const db = openDatabase(process.env.DATABASE_FILE || "service-desk.db");

// Optional demo data on first start (used by Docker Compose and the live demo).
// Tickets, accounts and articles are checked separately, so a database from
// before sign-in (or the knowledge base) existed gets those too.
const demoMode = process.env.SEED_DEMO === "true";
if (demoMode) {
  const { count } = db.prepare("SELECT COUNT(*) AS count FROM tickets").get();
  if (count === 0) console.log(`Seeded ${seed(db)} demo tickets.`);
  const { users } = db.prepare("SELECT COUNT(*) AS users FROM users").get();
  if (users === 0) console.log(`Created ${await seedUsers(db)} demo accounts.`);
  const { articles } = db.prepare("SELECT COUNT(*) AS articles FROM kb_articles").get();
  if (articles === 0) console.log(`Added ${seedKnowledge(db)} demo knowledge articles.`);
} else if (db.prepare("SELECT COUNT(*) AS users FROM users").get().users === 0) {
  console.log("No user accounts yet. Create one with: npm run create-user -- --username <name> --email <email> --role lead");
}

const clientDist = path.resolve(process.cwd(), "client/dist");

const demoAccounts = demoMode ? { password: DEMO_PASSWORD, usernames: DEMO_USERS.map((u) => u.username) } : null;

createApp({ db, clientDist, demoAccounts }).listen(port, () => {
  console.log(`Service desk running on http://localhost:${port}`);
});
