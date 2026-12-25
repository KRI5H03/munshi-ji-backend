import { and, asc, eq, ne, sql } from "drizzle-orm";
import { items, stockMovements } from "../db/schema/index.js";
import { undoMovements, type Moved, type Shortfall } from "../core/stockReturn.js";
import { db } from "../db/connection.js";
import type { Tx } from "./counter.service.js";
import { lockItemsInOrder } from "./stock-lock.js";

/** What this bill did to stock when it was saved. Empty if it was saved with stock tracking OFF. */
export async function movementsOfBill(tx: Tx, businessId: string, invoiceId: string): Promise<Moved[]> {
  return tx
    .select({ itemId: stockMovements.itemId, qtyChange: stockMovements.qtyChange })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.businessId, businessId),
        eq(stockMovements.invoiceId, invoiceId),
        ne(stockMovements.reason, "cancel"),
      ),
    )
    .orderBy(asc(stockMovements.createdAt), asc(stockMovements.id));
}

/** Whether this bill ever changed stock, so screens say "stock goes back" only when it is true. */
export async function billMovedStock(businessId: string, invoiceId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: stockMovements.id })
    .from(stockMovements)
    .where(and(eq(stockMovements.businessId, businessId), eq(stockMovements.invoiceId, invoiceId)))
    .limit(1);
  return row !== undefined;
}

/**
 * Undoes a cancelled bill's stock. `check` runs once the items are locked and before anything is
 * written, so it can refuse. Returns what could not be taken back, for the audit log.
 */
export async function returnStock(
  tx: Tx,
  a: { businessId: string; userId: string; invoiceId: string },
  check?: (moved: Moved[], locked: (typeof items.$inferSelect)[]) => void,
): Promise<Shortfall[]> {
  const moved = await movementsOfBill(tx, a.businessId, a.invoiceId);
  if (moved.length === 0) return [];
  // Locks every item first, in id order; deleted ones too: their stock still counts.
  const locked = await lockItemsInOrder(tx, a.businessId, moved.map((m) => m.itemId));
  check?.(moved, locked);
  const { changes, shortfalls } = undoMovements(moved, new Map(locked.map((i) => [i.id, i.stockQty])));
  for (const c of changes) {
    await tx.insert(stockMovements).values({
      businessId: a.businessId,
      itemId: c.itemId,
      invoiceId: a.invoiceId,
      qtyChange: c.qtyChange,
      reason: "cancel",
      createdBy: a.userId,
    });
    await tx
      .update(items)
      .set({ stockQty: sql`${items.stockQty} + ${c.qtyChange}`, updatedAt: new Date() })
      .where(and(eq(items.id, c.itemId), eq(items.businessId, a.businessId)));
  }
  return shortfalls;
}
