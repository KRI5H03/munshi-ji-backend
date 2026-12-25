import { and, count, eq, ilike, isNull, or, asc, sql } from "drizzle-orm";
import { likePattern, type Page, type Paging } from "../core/paging.js";
import { db } from "../db/connection.js";
import { auditLogs, items, stockMovements } from "../db/schema/index.js";
import { getBusiness } from "./business.service.js";
import { AppError } from "../utils/AppError.js";
import type {
  AdjustStockInput,
  CreateItemInput,
  UpdateItemInput,
} from "../validators/item.validator.js";
import { itemLabel } from "../core/itemLabel.js";
import { UUID_PATTERN } from "../utils/jwt.js";

export async function createItem(
  businessId: string,
  userId: string,
  input: CreateItemInput,
): Promise<typeof items.$inferSelect> {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .insert(items)
      .values({
        businessId,
        description: input.description,
        hsnCode: input.hsnCode,
        designNo: input.designNo ?? null,
        unit: input.unit,
        stockQty: input.openingStock,
      })
      .returning();
    if (!item) {
      throw new Error("createItem: insert returned no row.");
    }
    if (input.openingStock > 0) {
      await tx.insert(stockMovements).values({
        businessId,
        itemId: item.id,
        qtyChange: input.openingStock,
        reason: "opening",
        createdBy: userId,
      });
    }
    return item;
  });
}

/** Items list, A to Z by description. Search (description or design no.) runs over every item. */
export async function listItems(
  businessId: string,
  search: string | undefined,
  paging: Paging,
): Promise<Page<typeof items.$inferSelect>> {
  const where = and(
    eq(items.businessId, businessId),
    isNull(items.deletedAt),
    search ? or(ilike(items.description, likePattern(search)), ilike(items.designNo, likePattern(search))) : undefined,
  );
  const [rows, [counted]] = await Promise.all([
    db
      .select()
      .from(items)
      .where(where)
      .orderBy(asc(items.description), asc(items.id))
      .limit(paging.pageSize)
      .offset(paging.offset),
    db.select({ n: count() }).from(items).where(where),
  ]);
  return { rows, page: paging.page, pageSize: paging.pageSize, total: counted?.n ?? 0 };
}

export async function getItem(
  businessId: string,
  itemId: string,
): Promise<typeof items.$inferSelect> {
  if (!UUID_PATTERN.test(itemId)) {
    throw new AppError(400, "INVALID_ID", "Invalid item id.");
  }
  const [row] = await db
    .select()
    .from(items)
    .where(
      and(
        eq(items.id, itemId),
        eq(items.businessId, businessId),
        isNull(items.deletedAt),
      ),
    )
    .limit(1);
  if (!row) {
    throw new AppError(404, "ITEM_NOT_FOUND", "Item not found.");
  }
  return row;
}

export async function updateItem(
  businessId: string,
  itemId: string,
  input: UpdateItemInput,
): Promise<typeof items.$inferSelect> {
  const existing = await getItem(businessId, itemId);
  const [row] = await db
    .update(items)
    .set({
      description: input.description ?? existing.description,
      hsnCode: input.hsnCode ?? existing.hsnCode,
      // null clears it; left out keeps it.
      designNo: input.designNo === undefined ? existing.designNo : input.designNo,
      unit: input.unit ?? existing.unit,
      updatedAt: new Date(),
    })
    .where(and(eq(items.id, itemId), eq(items.businessId, businessId)))
    .returning();
  if (!row) {
    throw new Error("updateItem: update returned no row.");
  }
  return row;
}

export async function deleteItem(
  businessId: string,
  itemId: string,
): Promise<void> {
  await getItem(businessId, itemId);
  await db
    .update(items)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(items.id, itemId), eq(items.businessId, businessId)));
}

export async function adjustStock(
  businessId: string,
  userId: string,
  itemId: string,
  input: AdjustStockInput,
): Promise<typeof items.$inferSelect> {
  if (!UUID_PATTERN.test(itemId)) {
    throw new AppError(400, "INVALID_ID", "Invalid item id.");
  }
  if (!(await getBusiness(businessId)).trackStock) {
    throw new AppError(409, "STOCK_OFF", "Track stock is off for this firm. Turn it on in Firm settings.");
  }
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(items)
      .where(
        and(
          eq(items.id, itemId),
          eq(items.businessId, businessId),
          isNull(items.deletedAt),
        ),
      )
      .for("update");
    if (!item) {
      throw new AppError(404, "ITEM_NOT_FOUND", "Item not found.");
    }
    const newQty = item.stockQty + input.change;
    if (!(newQty >= 0)) {
      throw new AppError(
        409,
        "INSUFFICIENT_STOCK",
        `Only ${item.stockQty} left of ${itemLabel(item)}.`,
      );
    }
    await tx.insert(stockMovements).values({
      businessId,
      itemId,
      qtyChange: input.change,
      reason: "adjustment",
      createdBy: userId,
    });
    const [row] = await tx
      .update(items)
      .set({
        stockQty: sql`${items.stockQty} + ${input.change}`,
        updatedAt: new Date(),
      })
      .where(and(eq(items.id, itemId), eq(items.businessId, businessId)))
      .returning();
    if (!row) {
      throw new Error("adjustStock: update returned no row.");
    }
    await tx.insert(auditLogs).values({
      businessId,
      userId,
      tableName: "items",
      recordId: itemId,
      action: "update",
      oldData: { stockQty: item.stockQty },
      newData: {
        stockQty: row.stockQty,
        change: input.change,
        note: input.note,
      },
    });
    return row;
  });
}
