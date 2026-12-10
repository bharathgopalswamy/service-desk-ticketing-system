import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createAuth, hashPassword, readCookie, verifyPassword } from "../src/auth.js";
import { seed, seedUsers, DEMO_PASSWORD, DEMO_USERS } from "../src/seed.js";
import { PASSWORD, setup, USERS } from "./helpers.js";

const HOUR = 3600_000;

describe("passwords", () => {
  it("stores a salted scrypt hash, never the password", async () => {
    const a = await hashPassword("s3cret-pass", { cost: 1024 });
    const b = await hashPassword("s3cret-pass", { cost: 1024 });
    expect(a).toMatch(/^scrypt\$1024\$/);
    expect(a).not.toContain("s3cret-pass");
    expect(a).not.toBe(b); // different salt each time
    expect(await verifyPassword("s3cret-pass", a)).toBe(true);
    expect(await verifyPassword("wrong-pass", a)).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
  });

  it("validates new accounts", async () => {
    const auth = createAuth(openDatabase(":memory:"));
    const base = { username: "new.agent", email: "new@example.com", role: "agent", password: "long-enough" };
    await expect(auth.createUser({ ...base, password: "short" }, { cost: 1024 })).rejects.toThrow(/at least 8/);
    await expect(auth.createUser({ ...base, role: "admin" }, { cost: 1024 })).rejects.toThrow(/Role must be/);
    await expect(auth.createUser({ ...base, username: "has space" }, { cost: 1024 })).rejects.toThrow(/Username/);
    await auth.createUser(base, { cost: 1024 });
    await expect(auth.createUser({ ...base, username: "NEW.AGENT" }, { cost: 1024 })).rejects.toThrow(/already exists/);
  });

  it("reads a cookie from the Cookie header", () => {
    expect(readCookie("a=1; sd_session=abc%3D; b=2", "sd_session")).toBe("abc=");
    expect(readCookie(undefined, "sd_session")).toBeNull();
  });
});

describe("signing in and out", () => {
  let clock;
  let app;
  let db;

  beforeEach(async () => {
    clock = new Date("2026-11-26T09:00:00.000Z");
    db = openDatabase(":memory:");
    const auth = createAuth(db, { now: () => clock });
    await auth.createUser({ ...USERS.priya, password: PASSWORD }, { cost: 1024 });
    app = createApp({ db, now: () => clock });
  });

  const login = (agent, password = PASSWORD, username = "priya.n") =>
    agent.post("/api/auth/login").send({ username, password });

  it("sets an HttpOnly session cookie and reports the user", async () => {
    const agent = request.agent(app);
    const res = await login(agent);
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ id: 1, username: "priya.n", displayName: "Priya", email: "priya@example.com", role: "agent" });
    expect(res.body.user.passwordHash).toBeUndefined();
    const cookie = res.headers["set-cookie"][0];
    expect(cookie).toMatch(/^sd_session=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Max-Age=28800/); // 8 hours
    expect(cookie).not.toMatch(/Secure/); // plain HTTP in tests

    expect((await agent.get("/api/auth/me")).body.user.username).toBe("priya.n");
  });

  it("marks the cookie Secure behind an HTTPS proxy", async () => {
    const res = await request(app).post("/api/auth/login").set("X-Forwarded-Proto", "https")
      .send({ username: "priya.n", password: PASSWORD });
    expect(res.headers["set-cookie"][0]).toMatch(/Secure/);
  });

  it("gives the same answer for a wrong password and an unknown user", async () => {
    const wrongPassword = await login(request(app), "nope-nope");
    const unknownUser = await login(request(app), PASSWORD, "nobody");
    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownUser.body);
    expect(wrongPassword.body.message).toBe("Incorrect username or password.");
  });

  it("stores only a hash of the session token", async () => {
    const res = await login(request(app));
    const token = decodeURIComponent(res.headers["set-cookie"][0].split(";")[0].split("=")[1]);
    const stored = db.prepare("SELECT token_hash FROM sessions").all().map((r) => r.token_hash);
    expect(stored).toHaveLength(1);
    expect(stored[0]).not.toBe(token);
    expect(stored[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("locks a username for 15 minutes after 5 failed attempts", async () => {
    for (let i = 0; i < 5; i++) expect((await login(request(app), "wrong-guess")).status).toBe(401);

    const locked = await login(request(app)); // even the right password
    expect(locked.status).toBe(429);
    expect(locked.headers["retry-after"]).toBe("900");
    expect(locked.body.message).toMatch(/Too many failed sign-in attempts/);

    clock = new Date(clock.getTime() + 15 * 60_000);
    expect((await login(request(app))).status).toBe(200);
  });

  it("ends the session on sign-out", async () => {
    const agent = request.agent(app);
    await login(agent);
    expect((await agent.post("/api/auth/logout")).status).toBe(204);
    expect((await agent.get("/api/auth/me")).body.user).toBeNull();
    expect((await agent.get("/api/tickets")).status).toBe(401);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n).toBe(0);
  });

  it("expires a session 8 hours after sign-in", async () => {
    const agent = request.agent(app);
    await login(agent);
    clock = new Date(clock.getTime() + 8 * HOUR - 1000);
    expect((await agent.get("/api/tickets")).status).toBe(200);
    clock = new Date(clock.getTime() + 1000);
    const res = await agent.get("/api/tickets");
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Please sign in.");
  });

  it("signs out a deactivated user straight away", async () => {
    const agent = request.agent(app);
    await login(agent);
    db.prepare("UPDATE users SET active = 0 WHERE username = 'priya.n'").run();
    expect((await agent.get("/api/tickets")).status).toBe(401);
    expect((await login(request(app))).status).toBe(401);
  });

  it("blocks cross-site requests that change data", async () => {
    const agent = request.agent(app);
    await login(agent);
    const res = await agent.post("/api/auth/logout").set("Origin", "https://evil.example");
    expect(res.status).toBe(403);
    expect((await agent.get("/api/auth/me")).body.user).not.toBeNull();
  });
});

describe("demo accounts", () => {
  it("are listed on the sign-in page only in demo mode", async () => {
    const db = openDatabase(":memory:");
    await seedUsers(db, { cost: 1024 });
    const demo = createApp({ db, demoAccounts: { password: DEMO_PASSWORD, usernames: DEMO_USERS.map((u) => u.username) } });
    const res = await request(demo).get("/api/auth/demo");
    expect(res.body.password).toBe("demo1234");
    expect(res.body.accounts.map((a) => a.role)).toEqual(["requester", "agent", "agent", "agent", "lead"]);
    expect(res.body.accounts[0]).toEqual({ username: "taylor.reid", displayName: "Taylor Reid", role: "requester" });

    const normal = createApp({ db });
    expect((await request(normal).get("/api/auth/demo")).body).toEqual({ accounts: [], password: null });
  });

  it("let the demo requester see their own seeded tickets only", async () => {
    const db = openDatabase(":memory:");
    seed(db);
    await seedUsers(db, { cost: 1024 });
    const agent = request.agent(createApp({ db }));
    await agent.post("/api/auth/login").send({ username: "taylor.reid", password: DEMO_PASSWORD });
    const mine = await agent.get("/api/tickets");
    expect(mine.body).toHaveLength(3);
    expect(mine.body.every((t) => t.requesterEmail === "taylor.reid@example.edu")).toBe(true);
  });
});

describe("every ticket and report endpoint needs a sign-in", () => {
  it.each([
    ["get", "/api/tickets"],
    ["get", "/api/tickets/1"],
    ["get", "/api/tickets/1/history"],
    ["post", "/api/tickets"],
    ["patch", "/api/tickets/1/assignee"],
    ["patch", "/api/tickets/1/status"],
    ["post", "/api/tickets/1/comments"],
    ["get", "/api/reports/summary"],
    ["get", "/api/agents"],
  ])("%s %s → 401", async (method, path) => {
    const { app } = await setup();
    const res = await request(app)[method](path).send({});
    expect(res.status).toBe(401);
  });

  it("keeps health and meta public", async () => {
    const { app } = await setup();
    expect((await request(app).get("/api/health")).status).toBe(200);
    expect((await request(app).get("/api/meta")).status).toBe(200);
  });
});
