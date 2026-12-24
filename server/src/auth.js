import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { ROLES } from "./domain/permissions.js";

const scryptAsync = promisify(scrypt);

/** A working shift: sessions end 8 hours after sign-in, whatever happens. */
export const SESSION_HOURS = 8;
export const SESSION_COOKIE = "sd_session";
export const MIN_PASSWORD_LENGTH = 8;

export class AuthError extends Error {
  constructor(message, status = 401, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

// ---------------------------------------------------------------------------
// Passwords: scrypt (built into Node, memory-hard) with a random salt per user.
// Stored as "scrypt$N$salt$hash" so the cost can be raised later without
// breaking existing hashes.
// ---------------------------------------------------------------------------

const DEFAULT_COST = 16384; // N; tests pass a lower cost to stay fast
const KEY_LENGTH = 32;

export async function hashPassword(password, { cost = DEFAULT_COST } = {}) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_LENGTH, { N: cost });
  return `scrypt$${cost}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, cost, salt, hash] = String(stored).split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64"), expected.length, { N: Number(cost) });
  // Constant-time comparison: how long it takes doesn't reveal how many bytes matched.
  return timingSafeEqual(actual, expected);
}

// A hash of a random password, checked when the username doesn't exist, so a
// wrong username takes as long as a wrong password (no username probing by timing).
const decoyHash = hashPassword(randomBytes(16).toString("hex"));

// Only a hash of the session token is stored: a copy of the database
// can't be used to sign in as anyone.
const hashToken = (token) => createHash("sha256").update(token).digest("hex");

function toUser(row) {
  if (!row) return null;
  return { id: row.id, username: row.username, displayName: row.display_name, email: row.email, role: row.role };
}

/**
 * Users and sessions. Parameterised SQL only, like the ticket repository.
 * Usernames and emails are compared without case (lower() on both sides),
 * the same in SQLite and PostgreSQL.
 */
export function createAuth(db, { now = () => new Date(), sessionHours = SESSION_HOURS } = {}) {
  async function createUser({ username, displayName, email, role, password }, { cost } = {}) {
    if (!/^[a-z0-9._-]{2,40}$/i.test(username ?? "")) {
      throw new AuthError("Username must be 2–40 letters, digits, dots, dashes or underscores.", 400);
    }
    if (!ROLES.includes(role)) throw new AuthError(`Role must be one of: ${ROLES.join(", ")}.`, 400);
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      throw new AuthError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, 400);
    }
    const duplicate = new AuthError("A user with that username or email already exists.", 409);
    const taken = await db.get("SELECT 1 AS taken FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)", [username, email]);
    if (taken) throw duplicate;

    const passwordHash = await hashPassword(password, { cost });
    try {
      const { id } = await db.get(`
        INSERT INTO users (username, display_name, email, role, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        RETURNING id`, [username, displayName || username, email, role, passwordHash, now().toISOString()]);
      return getUser(id);
    } catch (error) {
      // Someone took the name while the password was being hashed: the unique index decides.
      if (db.isUniqueViolation(error)) throw duplicate;
      throw error;
    }
  }

  async function getUser(id) {
    return toUser(await db.get("SELECT * FROM users WHERE id = ?", [id]));
  }

  async function findActiveStaff(username) {
    return toUser(
      await db.get("SELECT * FROM users WHERE lower(username) = lower(?) AND active = 1 AND role IN ('agent', 'lead')", [username])
    );
  }

  async function listStaff() {
    const rows = await db.all("SELECT * FROM users WHERE active = 1 AND role IN ('agent', 'lead') ORDER BY role DESC, username");
    return rows.map(toUser);
  }

  /** Returns the user and a new session token, or null if the details are wrong. */
  async function signIn(username, password) {
    const row = await db.get("SELECT * FROM users WHERE lower(username) = lower(?) AND active = 1", [username]);
    const ok = await verifyPassword(password, row?.password_hash ?? (await decoyHash));
    if (!row || !ok) return null;

    const created = now();
    const expires = new Date(created.getTime() + sessionHours * 3600_000);
    const token = randomBytes(32).toString("base64url");
    await db.run("DELETE FROM sessions WHERE expires_at <= ?", [created.toISOString()]);
    await db.run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      [hashToken(token), row.id, created.toISOString(), expires.toISOString()]);
    return { user: toUser(row), token, expiresAt: expires };
  }

  /** The signed-in user for a session token, or null if missing, expired or deactivated. */
  async function userForToken(token) {
    if (!token) return null;
    const row = await db.get(`
      SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND u.active = 1`, [hashToken(token)]);
    if (!row) return null;
    // Compared as instants, so it doesn't matter how the database stores time.
    if (Date.parse(row.expires_at) <= now().getTime()) {
      await signOut(token);
      return null;
    }
    return toUser(row);
  }

  async function signOut(token) {
    if (token) await db.run("DELETE FROM sessions WHERE token_hash = ?", [hashToken(token)]);
  }

  return { createUser, getUser, findActiveStaff, listStaff, signIn, userForToken, signOut };
}

/**
 * Slows down password guessing: after 5 failed sign-ins for a username
 * within 15 minutes, further attempts get 429 until the window ends.
 * In memory, so it resets on restart; fine for one process.
 */
export function createLoginThrottle({ now = () => new Date(), maxFailures = 5, windowMs = 15 * 60_000 } = {}) {
  const failures = new Map();

  function current(key) {
    const entry = failures.get(key);
    if (entry && now().getTime() - entry.firstAt >= windowMs) {
      failures.delete(key);
      return null;
    }
    return entry;
  }

  return {
    /** Throws 429 (with Retry-After) if this username is locked. */
    check(username) {
      const entry = current(username.toLowerCase());
      if (entry && entry.count >= maxFailures) {
        const seconds = Math.ceil((entry.firstAt + windowMs - now().getTime()) / 1000);
        throw new AuthError(
          `Too many failed sign-in attempts. Try again in ${Math.ceil(seconds / 60)} minute(s).`,
          429,
          { "Retry-After": String(seconds) }
        );
      }
    },
    fail(username) {
      const key = username.toLowerCase();
      const entry = current(key) ?? { count: 0, firstAt: now().getTime() };
      entry.count += 1;
      failures.set(key, entry);
    },
    succeed(username) {
      failures.delete(username.toLowerCase());
    },
  };
}

/** Reads one cookie from the Cookie header (no extra dependency needed). */
export function readCookie(header, name) {
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > -1 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}
