import { randomUUID } from "node:crypto";
import { db } from "../../src/db/connection.js";
import { businesses, contacts, items, users } from "../../src/db/schema/index.js";

/** A fresh fake firm (state 09) with an owner, one customer, one supplier, one "both" and one item. */
export async function makeFirm(stockQty = 0) {
  const tag = randomUUID().replace(/-/g, "").slice(0, 13).toUpperCase();
  const [u] = await db.insert(users).values({ name: "Test", email: `${tag}@daily.local`, passwordHash: "x" }).returning();
  const [b] = await db.insert(businesses).values({ name: "DAILY FIRM", gstin: `09${tag}`, stateCode: "09", address: "Agra" }).returning();
  const businessId = b!.id;
  const party = (name: string, contactType: "customer" | "supplier" | "both") => ({ businessId, name, contactType, city: "Agra", stateCode: "09" });
  const rows = await db
    .insert(contacts)
    .values([party("VISHAL GARMENTS", "customer"), { ...party("AGRA THREADS", "supplier"), gstin: `09${tag}` }, party("RAMU KIRANA", "both")])
    .returning();
  const [i] = await db.insert(items).values({ businessId, description: "KURTA", hsnCode: "62114290", unit: "PCS", stockQty }).returning();
  const [customerId, supplierId, bothId] = rows.map((r) => r.id) as [string, string, string];
  return { businessId, userId: u!.id, customerId, supplierId, bothId, itemId: i!.id };
}

/** The error code of a refused call, or "OK". */
export const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code ?? String(e));
