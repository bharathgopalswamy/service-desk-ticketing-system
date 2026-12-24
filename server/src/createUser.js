import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { databaseTarget, openDatabase } from "./db.js";
import { createAuth } from "./auth.js";

/**
 * Creates an account from the command line, e.g. the first team lead:
 *
 *   npm run create-user -- --username sam.o --name "Sam Okafor" --email sam@example.org --role lead
 *
 * The password is asked for (or read from standard input when piped), so it
 * never appears in the command or the shell history.
 */
const { values } = parseArgs({
  options: {
    username: { type: "string" },
    name: { type: "string" },
    email: { type: "string" },
    role: { type: "string", default: "agent" },
  },
});

if (!values.username || !values.email) {
  console.error("Usage: npm run create-user -- --username <name> --email <email> [--name \"Full Name\"] [--role requester|agent|lead]");
  process.exit(1);
}

async function readPassword() {
  const rl = createInterface({ input: process.stdin, output: process.stdin.isTTY ? process.stdout : undefined });
  const password = await rl.question(process.stdin.isTTY ? "Password (min 8 characters): " : "");
  rl.close();
  return password.trim();
}

// The same database the server uses: DATABASE_URL (PostgreSQL) or DATABASE_FILE (SQLite).
const db = await openDatabase(databaseTarget());
try {
  const user = await createAuth(db).createUser({
    username: values.username,
    displayName: values.name,
    email: values.email,
    role: values.role,
    password: await readPassword(),
  });
  console.log(`Created ${user.role} ${user.username} (${user.email}).`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
