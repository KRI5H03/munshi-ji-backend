// Opening GST credit, over HTTP. Opt-in, see payments.test.ts for how to run.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import { auditLogs } from "../../src/db/schema/index.js";
import { makeFirm } from "./helpers.js";
import { join, startHttp } from "./http.js";

const PATH = "/businesses/gst-opening";
const april = { month: "2026-04", cgst: 10_000, sgst: 20_000, igst: 30_001 };

describe.skipIf(process.env.INTEGRATION !== "1")("opening GST credit (Postgres)", () => {
  let http: Awaited<ReturnType<typeof startHttp>>;
  let owner: { userId: string; businessId: string };
  beforeAll(async () => {
    http = await startHttp();
  });
  beforeEach(async () => {
    const f = await makeFirm();
    owner = await join(f.businessId, "owner", f.userId);
  });
  afterAll(async () => {
    await http.stop();
    await db.$client.end();
  });
  const logs = () =>
    db
      .select({ action: auditLogs.action, old: auditLogs.oldData, now: auditLogs.newData, by: auditLogs.userId })
      .from(auditLogs)
      .where(and(eq(auditLogs.businessId, owner.businessId), eq(auditLogs.tableName, "gst_opening_credits")))
      .orderBy(asc(auditLogs.createdAt));

  it("set, correct, remove: each one in the audit log with old and new figures", async () => {
    expect((await http.call(owner, "GET", PATH)).json).toEqual({ opening: null });
    expect((await http.call(owner, "PUT", PATH, april)).json).toEqual({ opening: april });
    const july = { ...april, month: "2026-07", igst: 0 };
    expect((await http.call(owner, "PUT", PATH, july)).json).toEqual({ opening: july });
    expect((await http.call(owner, "GET", PATH)).json).toEqual({ opening: july });
    expect((await http.call(owner, "DELETE", PATH)).status).toBe(204);
    expect((await http.call(owner, "GET", PATH)).json).toEqual({ opening: null });
    const by = owner.userId;
    expect(await logs()).toEqual([
      { action: "create", old: null, now: april, by },
      { action: "update", old: april, now: july, by },
      { action: "delete", old: july, now: null, by },
    ]);
  });

  it("staff can neither see nor change it", async () => {
    await http.call(owner, "PUT", PATH, april);
    const staff = await join(owner.businessId, "staff");
    for (const [method, body] of [["GET"], ["PUT", april], ["DELETE"]] as const) {
      expect((await http.call(staff, method, PATH, body)).status).toBe(403);
    }
    expect((await http.call(owner, "GET", PATH)).json).toEqual({ opening: april });
  });

  it("another firm's owner cannot reach it", async () => {
    await http.call(owner, "PUT", PATH, april);
    const other = await makeFirm();
    const stranger = await join(other.businessId, "owner", other.userId);
    expect((await http.call(stranger, "GET", PATH)).json).toEqual({ opening: null });
    expect((await http.call({ ...stranger, businessId: owner.businessId }, "GET", PATH)).status).toBe(403);
  });

  it("refuses part paise, minus amounts, unreal and future months", async () => {
    for (const bad of [{ cgst: 1.5 }, { igst: -1 }, { month: "2026-13" }, { month: "2026-04-01" }, { month: "0001-01" }, { sgst: undefined }]) {
      expect((await http.call(owner, "PUT", PATH, { ...april, ...bad })).json.error.code).toBe("VALIDATION_FAILED");
    }
    expect((await http.call(owner, "PUT", PATH, { ...april, month: "2999-01" })).json.error.code).toBe("FUTURE_DATE");
    expect(await logs()).toEqual([]);
  });

  it("two saves at the same moment: one row, and the log is a chain", async () => {
    await Promise.all([1, 2, 3, 4].map((n) => http.call(owner, "PUT", PATH, { ...april, cgst: n })));
    const l = await logs();
    expect(l.map((x) => x.action).sort()).toEqual(["create", "update", "update", "update"]);
  });
});
