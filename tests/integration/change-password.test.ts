// Change password over real HTTP, against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/change-password.test.ts
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import app from "../../src/app.js";
import { db } from "../../src/db/connection.js";
import { users } from "../../src/db/schema/index.js";
import { hashPassword } from "../../src/utils/password.js";

const run = process.env.INTEGRATION === "1";
const OLD = "old-password-1";
const NEW = "new-password-2";

describe.skipIf(!run)("change password (Postgres)", () => {
  let server: Server;
  let email = "";
  let id = "";
  const written: string[] = [];

  async function call(method: string, path: string, body?: unknown, token?: string) {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://localhost:${port}/api/auth${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    written.push(text);
    return { status: res.status, json: JSON.parse(text) as { token: string; error?: { code: string; message: string } } };
  }
  const login = (password: string) => call("POST", "/login", { email, password });
  const change = (token: string, currentPassword: string, newPassword = NEW) => call("POST", "/change-password", { currentPassword, newPassword }, token);
  const works = async (token: string) => (await call("GET", "/me", undefined, token)).status;

  beforeAll(async () => {
    server = app.listen(0);
    await new Promise((ok) => server.once("listening", ok));
  });
  beforeEach(async () => {
    for (const how of ["log", "info", "warn", "error"] as const) vi.spyOn(console, how).mockImplementation((...a) => void written.push(a.map(String).join(" ")));
    written.length = 0;
    email = `${randomUUID()}@pw.local`;
    const [u] = await db.insert(users).values({ name: "Test", email, passwordHash: await hashPassword(OLD) }).returning();
    id = u!.id;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await new Promise((ok) => server.close(ok));
    await db.$client.end();
  });

  it("changes it: this device stays in, the other is out, only the new password logs in", async () => {
    const here = (await login(OLD)).json.token;
    const other = (await login(OLD)).json.token;
    const r = await change(here, OLD);
    expect([r.status, Object.keys(r.json)]).toEqual([200, ["token"]]);
    expect([await works(r.json.token), await works(other), await works(here)]).toEqual([200, 401, 401]);
    expect([(await login(OLD)).status, (await login(NEW)).status]).toEqual([401, 200]);
  });

  it("a wrong current password is a 400 that changes nothing and keeps the login", async () => {
    const { token } = (await login(OLD)).json;
    const r = await change(token, "not-my-password");
    expect([r.status, r.json.error]).toEqual([400, { code: "WRONG_PASSWORD", message: "The current password is wrong. 4 tries left." }]);
    expect([await works(token), (await login(OLD)).status]).toEqual([200, 200]);
  });

  it("20 wrong tries at once: only 5 are checked, then even the right one waits 15 minutes", async () => {
    const { token } = (await login(OLD)).json;
    const codes = (await Promise.all(Array.from({ length: 20 }, () => change(token, "not-my-password")))).map((r) => r.json.error!.code);
    expect(codes.filter((c) => c === "WRONG_PASSWORD")).toHaveLength(5);
    expect(codes.filter((c) => c === "TOO_MANY_TRIES")).toHaveLength(15);
    expect((await change(token, OLD)).status).toBe(429);
    await db.update(users).set({ passwordTriedAt: sql`now() - interval '16 minutes'` }).where(eq(users.id, id));
    expect((await change(token, OLD)).status).toBe(200);
  });

  it("a right password starts the count again", async () => {
    let { token } = (await login(OLD)).json;
    for (let k = 0; k < 4; k++) await change(token, "not-my-password");
    token = (await change(token, OLD)).json.token;
    expect((await change(token, "not-my-password")).json.error!.message).toContain("4 tries left");
  });

  it("two devices change it at the same moment: one wins, and only its token works", async () => {
    const tokens = [(await login(OLD)).json.token, (await login(OLD)).json.token];
    const out = await Promise.all(tokens.map((t, k) => change(t, OLD, `${NEW}-${k}`)));
    const won = out.filter((r) => r.status === 200);
    expect(won).toHaveLength(1);
    expect(await works(won[0]!.json.token)).toBe(200);
  });

  it("the new password follows the register rule; no login, no change", async () => {
    const { token } = (await login(OLD)).json;
    for (const bad of ["short-7", "x".repeat(73), "क".repeat(30)]) expect((await change(token, OLD, bad)).json.error!.code).toBe("VALIDATION_FAILED");
    expect((await call("POST", "/change-password", { currentPassword: OLD, newPassword: NEW })).status).toBe(401);
  });

  it("a deleted user's login stops working", async () => {
    const { token } = (await login(OLD)).json;
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, id));
    expect(await works(token)).toBe(401);
  });

  it("no password or hash is ever logged or sent back", async () => {
    const { token } = (await login(OLD)).json;
    await change(token, "typed-wrong-9");
    await change(token, OLD);
    const all = written.join("\n");
    for (const secret of [OLD, NEW, "typed-wrong-9", "$2b$", "passwordHash"]) expect(all).not.toContain(secret);
  });
});
