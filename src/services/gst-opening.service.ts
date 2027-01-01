// The GST credit a firm already had when it started here. The owner types it from the CA's figures.
import { eq } from "drizzle-orm";
import { auditLogs, businesses, gstOpeningCredits } from "../db/schema/index.js";
import { db } from "../db/connection.js";
import type { Tx } from "./counter.service.js";
import { AppError } from "../utils/AppError.js";
import { todayInIndia } from "../core/payments.js";
import type { SetGstOpeningInput } from "../validators/gst-opening.validator.js";

export type GstOpening = { month: string; cgst: number; sgst: number; igst: number }; // month: YYYY-MM

type Row = typeof gstOpeningCredits.$inferSelect;
const plain = (r: Row): GstOpening => ({ month: r.month.slice(0, 7), cgst: r.cgst, sgst: r.sgst, igst: r.igst });

async function rowOf(tx: Tx | typeof db, businessId: string): Promise<Row | null> {
  const [row] = await tx.select().from(gstOpeningCredits).where(eq(gstOpeningCredits.businessId, businessId));
  return row ?? null;
}

export async function getGstOpening(businessId: string, tx: Tx | typeof db = db): Promise<GstOpening | null> {
  const row = await rowOf(tx, businessId);
  return row && plain(row);
}

/** Sets or corrects it; null removes it. Every change goes in the audit log with the old figures. */
export async function setGstOpening(businessId: string, userId: string, input: SetGstOpeningInput | null): Promise<GstOpening | null> {
  if (input && input.month > todayInIndia().slice(0, 7)) {
    throw new AppError(400, "FUTURE_DATE", "The opening month cannot be in the future.");
  }
  return db.transaction(async (tx) => {
    // One change at a time, so the log always holds the true old figures.
    await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, businessId)).for("update");
    const old = await rowOf(tx, businessId);
    const log = (recordId: string, action: "create" | "update" | "delete", now: GstOpening | null) =>
      tx.insert(auditLogs).values({ businessId, userId, tableName: "gst_opening_credits", recordId, action, oldData: old && plain(old), newData: now });
    if (!input) {
      if (!old) return null;
      await tx.delete(gstOpeningCredits).where(eq(gstOpeningCredits.id, old.id));
      await log(old.id, "delete", null);
      return null;
    }
    const values = { month: `${input.month}-01`, cgst: input.cgst, sgst: input.sgst, igst: input.igst };
    const [row] = old
      ? await tx.update(gstOpeningCredits).set({ ...values, updatedAt: new Date() }).where(eq(gstOpeningCredits.id, old.id)).returning()
      : await tx.insert(gstOpeningCredits).values({ businessId, createdBy: userId, ...values }).returning();
    if (!row) throw new Error("setGstOpening: no row came back.");
    await log(row.id, old ? "update" : "create", plain(row));
    return plain(row);
  });
}
