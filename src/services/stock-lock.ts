import { and, asc, eq, inArray } from "drizzle-orm";
import { items } from "../db/schema/index.js";
import type { Tx } from "./counter.service.js";

/**
 * Locks these items (FOR UPDATE) in id order before any stock change.
 * Every path that changes stock (sale save / cancel, purchase save / cancel) takes
 * its locks in the same order, so two bills sharing items can never wait on
 * each other in a circle (deadlock). Deleted items are locked too: their stock still counts.
 */
export async function lockItemsInOrder(tx: Tx, businessId: string, itemIds: string[]) {
  const ids = [...new Set(itemIds)].sort();
  if (ids.length === 0) return [];
  return tx
    .select()
    .from(items)
    .where(and(eq(items.businessId, businessId), inArray(items.id, ids)))
    .orderBy(asc(items.id))
    .for("update");
}
