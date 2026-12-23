import { openSqlite } from "./database/sqlite.js";
import { openPostgres } from "./database/postgres.js";

export { migrate } from "./database/sqlite.js";

/**
 * One storage interface, two databases.
 *
 *   SQLite (default)  a single file, or ":memory:"; nothing to install.
 *   PostgreSQL        when DATABASE_URL is set (postgres://…).
 *
 * Both adapters return an object with the same async methods, and every
 * query in the app is written once, in SQL both databases understand:
 *
 *   get(sql, params)    first row or undefined
 *   all(sql, params)    all rows
 *   run(sql, params)    { changes }  (INSERT … RETURNING id uses get())
 *   exec(sql)           a script without parameters
 *   transaction(fn)     fn(tx) runs in one transaction; tx has the same methods.
 *                       Throwing inside rolls everything back.
 *   forUpdate           " FOR UPDATE" on PostgreSQL (row lock), "" on SQLite
 *   isUniqueViolation(error)
 *   close()
 *
 * Placeholders are written as `?`; the PostgreSQL adapter numbers them.
 */
export async function openDatabase(target = ":memory:", options = {}) {
  if (/^postgres(ql)?:\/\//.test(target)) return openPostgres(target, options);
  return openSqlite(target);
}

/** Which database to open: DATABASE_URL (PostgreSQL) wins over DATABASE_FILE (SQLite). */
export function databaseTarget(env = process.env) {
  return env.DATABASE_URL || env.DATABASE_FILE || "service-desk.db";
}

/** A connection string without its password, safe to print in logs. */
export function describeTarget(target) {
  if (!/^postgres(ql)?:\/\//.test(target)) return `SQLite (${target})`;
  try {
    const url = new URL(target);
    return `PostgreSQL (${url.hostname}${url.port ? `:${url.port}` : ""}${url.pathname})`;
  } catch {
    return "PostgreSQL";
  }
}

/** SQL for the hours between two timestamp columns, in each database's dialect. */
export function hoursBetween(db, later, earlier) {
  return db.dialect === "postgres"
    ? `(EXTRACT(EPOCH FROM (${later} - ${earlier})) / 3600.0)::numeric`
    : `((julianday(${later}) - julianday(${earlier})) * 24)`; // julianday returns days
}
