// Opening balance of a party: what was owed BEFORE the "as on" day starts, one amount per side.
// Bills and payments dated on that day or later come on top of it. Older ones are refused: they are
// already inside the amount, so counting them again would double the money.
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { auditLogs, contacts, invoices, openingBalances, payments } from "../db/schema/index.js";
import { db } from "../db/connection.js";
import type { Tx } from "./counter.service.js";
import { AppError } from "../utils/AppError.js";
import { UUID_PATTERN } from "../utils/jwt.js";
import { formatPaise } from "../core/money.js";
import { todayInIndia } from "../core/payments.js";
import type { SetOpeningInput } from "../validators/opening.validator.js";

export type Side = "customer" | "supplier";
type Row = typeof openingBalances.$inferSelect;

const dmy = (iso: string) => iso.split("-").reverse().join("-");

export async function openingOf(tx: Tx | typeof db, businessId: string, contactId: string, side: Side): Promise<Row | null> {
  const [row] = await tx
    .select()
    .from(openingBalances)
    .where(and(eq(openingBalances.businessId, businessId), eq(openingBalances.contactId, contactId), eq(openingBalances.side, side)));
  return row ?? null;
}

/**
 * Refuses a bill or payment dated before the party's opening balance. Call it AFTER the row is
 * inserted: that insert waits for setOpening's lock on the party, so the two can never miss each other.
 */
export async function assertNotBeforeOpening(tx: Tx, a: { businessId: string; contactId: string; side: Side; date: string; what: string }) {
  const open = await openingOf(tx, a.businessId, a.contactId, a.side);
  if (open && a.date < open.asOn) {
    throw new AppError(
      400,
      "BEFORE_OPENING",
      `${a.what} date cannot be before ${dmy(open.asOn)}: this party's opening balance already includes everything before that day.`,
    );
  }
}

/** The part of a supplier's opening balance that is already paid. */
export async function paidOfOpening(tx: Tx, businessId: string, contactId: string): Promise<number> {
  const [row] = await tx
    .select({ paid: sql<string>`coalesce(sum(${payments.amount}), 0)` })
    .from(payments)
    .where(
      and(
        eq(payments.businessId, businessId),
        eq(payments.contactId, contactId),
        eq(payments.direction, "paid"),
        eq(payments.status, "active"),
        isNull(payments.invoiceId),
      ),
    );
  return Number(row?.paid ?? 0);
}

/** The oldest active bill or payment on this side. */
async function oldestEntry(tx: Tx, businessId: string, contactId: string, side: Side) {
  const [bill] = await tx
    .select({ date: invoices.date, no: sql<string>`coalesce(${invoices.invoiceNo}, ${invoices.supplierInvoiceNo})` })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        eq(invoices.billedToContactId, contactId),
        eq(invoices.docType, side === "customer" ? "sale" : "purchase"),
        eq(invoices.status, "active"),
      ),
    )
    .orderBy(asc(invoices.date))
    .limit(1);
  const [pay] = await tx
    .select({ date: payments.date, no: payments.receiptNo })
    .from(payments)
    .where(
      and(
        eq(payments.businessId, businessId),
        eq(payments.contactId, contactId),
        eq(payments.direction, side === "customer" ? "received" : "paid"),
        eq(payments.status, "active"),
      ),
    )
    .orderBy(asc(payments.date))
    .limit(1);
  if (bill && (!pay || bill.date <= pay.date)) return { date: bill.date, what: `bill ${bill.no}` };
  return pay ? { date: pay.date, what: pay.no ? `receipt ${pay.no}` : "a payment" } : null;
}

/** PUT /contacts/:id/opening-balance (owner). Sets, corrects or (amount 0) removes it. */
export async function setOpening(businessId: string, userId: string, contactId: string, input: SetOpeningInput): Promise<Row | null> {
  if (!UUID_PATTERN.test(contactId)) throw new AppError(400, "INVALID_ID", "Invalid contact id.");
  const { side, amount, asOn } = input;
  if (amount > 0 && asOn > todayInIndia()) throw new AppError(400, "FUTURE_DATE", "The opening date cannot be in the future.");
  return db.transaction(async (tx) => {
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.businessId, businessId), isNull(contacts.deletedAt)))
      .for("update");
    if (!contact) throw new AppError(404, "CONTACT_NOT_FOUND", "Contact not found.");
    if (contact.contactType !== "both" && contact.contactType !== side) {
      throw new AppError(400, side === "customer" ? "NOT_A_CUSTOMER" : "NOT_A_SUPPLIER", `${contact.name} is not a ${side}.`);
    }
    const old = await openingOf(tx, businessId, contactId, side);
    if (side === "supplier") {
      const paid = await paidOfOpening(tx, businessId, contactId);
      if (amount < paid) {
        throw new AppError(409, "OPENING_ALREADY_PAID", `₹${formatPaise(paid)} of this opening balance is already paid. It cannot be less than that.`);
      }
    }
    const log = (recordId: string, action: "create" | "update" | "delete", now: object | null) =>
      tx.insert(auditLogs).values({
        businessId,
        userId,
        tableName: "opening_balances",
        recordId,
        action,
        oldData: old && { side, amount: old.amount, asOn: old.asOn },
        newData: now,
      });
    if (amount === 0) {
      if (!old) return null;
      await tx.delete(openingBalances).where(eq(openingBalances.id, old.id));
      await log(old.id, "delete", null);
      return null;
    }
    const oldest = await oldestEntry(tx, businessId, contactId, side);
    if (oldest && oldest.date < asOn) {
      throw new AppError(
        409,
        "OLDER_ENTRIES",
        `${contact.name} already has ${oldest.what} dated ${dmy(oldest.date)}, before ${dmy(asOn)}. It would be counted twice. Choose ${dmy(oldest.date)} or an earlier date.`,
      );
    }
    const [row] = await tx
      .insert(openingBalances)
      .values({ businessId, contactId, side, amount, asOn, createdBy: userId })
      .onConflictDoUpdate({
        target: [openingBalances.businessId, openingBalances.contactId, openingBalances.side],
        set: { amount, asOn, updatedAt: new Date() },
      })
      .returning();
    if (!row) throw new Error("setOpening: upsert returned no row.");
    await log(row.id, old ? "update" : "create", { side, amount, asOn });
    return row;
  });
}
