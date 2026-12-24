// "npm start" = migrate, then serve. Runs the real thing from a built copy of the app, against
// a scratch database it creates and drops. Opt-in, local Postgres only:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/migrate.test.ts
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import postgres from "postgres";

const run = process.env.INTEGRATION === "1";
const ROOT = resolve(import.meta.dirname, "../..");
const MIGRATIONS = "src/db/migrations";
const SCRATCH = `munshiji_migrate_${process.pid}`;

type Journal = { entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[] };

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, ok));
  const { port } = s.address() as AddressInfo;
  await new Promise((ok) => s.close(ok));
  return port;
}

describe.skipIf(!run)("npm start migrates first (Postgres)", () => {
  let app = "";
  let url = "";
  let admin: postgres.Sql;

  /** Runs `npm start` until the server is live (then stops it) or the command ends by itself. */
  async function npmStart(databaseUrl = url) {
    const port = await freePort();
    const child = spawn("npm", ["start"], {
      cwd: app,
      detached: true, // own process group, so npm and the server stop together
      env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port), JWT_SECRET: "x".repeat(32), NODE_ENV: "test" },
    });
    let out = "";
    let live = false;
    const code = await new Promise<number | null>((done) => {
      const read = (chunk: Buffer) => {
        out += chunk;
        if (!live && out.includes(`Server live at port ${port}`)) {
          live = true;
          process.kill(-child.pid!, "SIGTERM");
        }
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.on("close", done);
    });
    return { out, live, code };
  }

  function addMigration(tag: string, sql: string, when?: number) {
    const file = join(app, MIGRATIONS, "meta/_journal.json");
    const journal = JSON.parse(readFileSync(file, "utf8")) as Journal;
    const last = journal.entries.at(-1)!;
    journal.entries.push({ ...last, idx: last.idx + 1, tag, when: when ?? last.when + 1000 });
    writeFileSync(file, JSON.stringify(journal));
    writeFileSync(join(app, MIGRATIONS, `${tag}.sql`), sql);
  }

  async function query(sql: string) {
    const db = postgres(url, { max: 1 });
    try {
      return await db.unsafe(sql);
    } finally {
      await db.end();
    }
  }
  const appliedCount = async () => Number((await query("select count(*) from drizzle.__drizzle_migrations"))[0]!.count);
  const tableExists = async (name: string) => (await query(`select to_regclass('public.${name}') as t`))[0]!.t !== null;

  beforeAll(async () => {
    const base = new URL(process.env.DATABASE_URL!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) throw new Error("migrate.test.ts is local only");
    admin = postgres(base.href, { max: 1, onnotice: () => {} });
    base.pathname = `/${SCRATCH}`;
    url = base.href;

    app = mkdtempSync(join(tmpdir(), "munshi-migrate-"));
    execFileSync("npx", ["tsc", "--outDir", join(app, "dist")], { cwd: ROOT });
    cpSync(join(ROOT, "package.json"), join(app, "package.json"));
    symlinkSync(join(ROOT, "node_modules"), join(app, "node_modules"));
  }, 60_000);

  beforeEach(async () => {
    rmSync(join(app, "src"), { recursive: true, force: true });
    cpSync(join(ROOT, MIGRATIONS), join(app, MIGRATIONS), { recursive: true });
    await admin.unsafe(`drop database if exists ${SCRATCH} with (force)`);
    await admin.unsafe(`create database ${SCRATCH}`);
  });

  afterAll(async () => {
    await admin.unsafe(`drop database if exists ${SCRATCH} with (force)`);
    await admin.end();
    rmSync(app, { recursive: true, force: true });
  });

  it("empty database: applies every migration, then starts; second start has nothing to apply", async () => {
    const first = await npmStart();
    expect(first.out).toContain("applied 0000_simple_sasquatch");
    expect(first.live).toBe(true);
    const count = await appliedCount();

    const second = await npmStart();
    expect(second.out).toContain("nothing to apply");
    expect(second.live).toBe(true);
    expect(await appliedCount()).toBe(count);
  }, 60_000);

  it("one new migration: applies only that one, then starts", async () => {
    await npmStart();
    addMigration("9000_new", "create table migrate_new (id int);");
    const r = await npmStart();
    expect(r.out.match(/applied \S+/g)).toEqual(["applied 9000_new"]);
    expect(r.live).toBe(true);
    expect(await tableExists("migrate_new")).toBe(true);
  }, 60_000);

  it("broken migration: exit 1 with the reason, nothing half-applied, server not started", async () => {
    await npmStart();
    const count = await appliedCount();
    addMigration("9000_good", "create table migrate_good (id int);");
    addMigration("9001_broken", "alter table no_such_table add column x int;");
    const r = await npmStart();
    expect(r.code).toBe(1);
    expect(r.live).toBe(false);
    expect(r.out).toContain('relation "no_such_table" does not exist');
    expect(r.out).not.toContain("applied 9000_good");
    expect(await tableExists("migrate_good")).toBe(false);
    expect(await appliedCount()).toBe(count);
  }, 60_000);

  it("database unreachable: exit 1 with the reason and no password, server not started", async () => {
    const r = await npmStart(`postgresql://someone:s3cret@localhost:${await freePort()}/nowhere`);
    expect(r.code).toBe(1);
    expect(r.live).toBe(false);
    expect(r.out).toContain("ECONNREFUSED");
    expect(r.out).not.toContain("s3cret");
  }, 60_000);

  // Drizzle only compares dates: a migration dated before the last applied one is skipped silently.
  it("migration older than the last applied one: exit 1 instead of a silent skip", async () => {
    await npmStart();
    addMigration("9000_late", "create table migrate_late (id int);", 1);
    const r = await npmStart();
    expect(r.code).toBe(1);
    expect(r.live).toBe(false);
    expect(r.out).toContain("9000_late");
  }, 60_000);
});
