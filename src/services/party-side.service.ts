// A party has a customer side and a supplier side; its type decides which ones show. Changing the
// type must not hide a side that still has active bills, payments or an opening balance.
import { and, count, eq, isNull } from "drizzle-orm";
import { contacts, invoices, openingBalances, payments } from "../db/schema/index.js";
import type { Tx } from "./counter.service.js";
import { AppError } from "../utils/AppError.js";

type ContactRow = typeof contacts.$inferSelect;
type ContactType = ContactRow["contactType"];
export type Side = "customer" | "supplier";

const SIDES: Side[] = ["customer", "supplier"];
const LABEL: Record<ContactType, string> = { customer: "Customer", supplier: "Supplier", both: "Both" };
export const hasSide = (type: ContactType, side: Side) => type === "both" || type === side;

/** The party must be on this side to get a sale bill (customer) or a purchase (supplier). */
export function assertSide(contact: ContactRow, side: Side): void {
  if (hasSide(contact.contactType, side)) return;
  throw side === "customer"
    ? new AppError(400, "NOT_A_CUSTOMER", `${contact.name} is a supplier, not a customer.`)
    : new AppError(400, "NOT_A_SUPPLIER", `${contact.name} is a customer, not a supplier.`);
}

/**
 * First step of saving a bill: holds the party row until the bill is saved, and checks its type
 * again. Many bills can hold it together (KEY SHARE), but a type change (FOR UPDATE) waits for
 * them, and they wait for it. So the two can never miss each other.
 */
export async function lockPartyForBill(tx: Tx, businessId: string, contactId: string, side: Side): Promise<void> {
  const [contact] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.businessId, businessId), isNull(contacts.deletedAt)))
    .for("key share");
  if (!contact) throw new AppError(404, "CONTACT_NOT_FOUND", "Contact not found.");
  assertSide(contact, side);
}

export type SideUsage = { bills: number; payments: number; opening: boolean };

/** What is active on one side. Cancelled bills and payments do not count. */
async function sideUsage(tx: Tx, businessId: string, contactId: string, side: Side): Promise<SideUsage> {
  const customer = side === "customer";
  const [bills] = await tx
    .select({ n: count() })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        eq(invoices.billedToContactId, contactId),
        eq(invoices.docType, customer ? "sale" : "purchase"),
        eq(invoices.status, "active"),
      ),
    );
  const [pays] = await tx
    .select({ n: count() })
    .from(payments)
    .where(
      and(
        eq(payments.businessId, businessId),
        eq(payments.contactId, contactId),
        eq(payments.direction, customer ? "received" : "paid"),
        eq(payments.status, "active"),
      ),
    );
  const [opens] = await tx
    .select({ n: count() })
    .from(openingBalances)
    .where(and(eq(openingBalances.businessId, businessId), eq(openingBalances.contactId, contactId), eq(openingBalances.side, side)));
  return { bills: bills?.n ?? 0, payments: pays?.n ?? 0, opening: (opens?.n ?? 0) > 0 };
}

/** "Can't change RAMU to Customer: it still has 2 purchase bills and 1 payment as a supplier. …" */
export function typeInUseMessage(name: string, to: ContactType, side: Side, u: SideUsage): string {
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  const has = [
    u.bills > 0 ? n(u.bills, side === "customer" ? "sale bill" : "purchase bill") : "",
    u.payments > 0 ? n(u.payments, "payment") : "",
    u.opening ? "an opening balance" : "",
  ].filter(Boolean);
  const list = has.join(", ").replace(/, ([^,]*)$/, " and $1");
  return `Can't change ${name} to ${LABEL[to]}: it still has ${list} as a ${side}, which would be hidden. Choose Both instead.`;
}

/** Call it holding the party row FOR UPDATE. */
export async function assertTypeChangeHidesNothing(tx: Tx, contact: ContactRow, to: ContactType): Promise<void> {
  for (const side of SIDES) {
    if (hasSide(to, side) || !hasSide(contact.contactType, side)) continue;
    const u = await sideUsage(tx, contact.businessId, contact.id, side);
    if (u.bills + u.payments > 0 || u.opening) {
      throw new AppError(409, "PARTY_TYPE_IN_USE", typeInUseMessage(contact.name, to, side, u));
    }
  }
}
