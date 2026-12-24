// Applies the pending migrations, then exits. "npm start" runs this before the server, so any
// error here must exit 1: the server then does not start and the old deploy keeps running.
// Not drizzle-kit: it hid a connection error from us.
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { env } from "../config/env.js";

// tsc does not copy .sql files to dist. src/db and dist/db are equally deep, so this finds the
// one real folder from both.
const migrationsFolder = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));

type Entry = { tag: string; when: number };

const client = postgres(env.DATABASE_URL, { max: 1, onnotice: () => {} });

/** The `when` of every migration this database already has. */
async function appliedDates(): Promise<number[]> {
  const [table] = await client`select to_regclass('drizzle.__drizzle_migrations') as name`;
  if (!table?.name) return [];
  const rows = await client`select created_at from drizzle.__drizzle_migrations`;
  return rows.map((r) => Number(r.created_at));
}

async function run() {
  const journal = JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8")) as { entries: Entry[] };
  const applied = await appliedDates();
  const pending = journal.entries.filter((m) => !applied.includes(m.when));
  if (pending.length === 0) {
    console.log(`Migrations: nothing to apply (${journal.entries.length} already in the database)`);
    return;
  }

  // Drizzle skips these without a word: it only applies what is newer than the last applied one.
  const newest = Math.max(0, ...applied);
  const late = pending.filter((m) => m.when <= newest);
  if (late.length > 0) {
    throw new Error(`older than the last applied migration, so drizzle would skip it: ${late.map((m) => m.tag).join(", ")}. Generate it again.`);
  }

  console.log(`Migrations: ${pending.length} to apply: ${pending.map((m) => m.tag).join(", ")}`);
  await migrate(drizzle(client), { migrationsFolder }); // one transaction: all of them or none
  for (const m of pending) console.log(`Migrations: applied ${m.tag}`);
}

/** Drizzle and Node wrap the real reason (sometimes with an empty message), so print every level. */
function reasons(e: unknown): string[] {
  if (!(e instanceof Error)) return [String(e)];
  const code = "code" in e ? ` (${String(e.code)})` : "";
  return [`${e.message || e.name}${code}`, ...(e.cause === undefined ? [] : reasons(e.cause))];
}

try {
  await run();
} catch (e) {
  console.error("Migrations: FAILED");
  for (const r of reasons(e)) console.error(`  ${r}`);
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 5 });
}
