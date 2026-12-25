// A party that has active bills or payments cannot be deleted: its account would vanish from
// the Customers list while money is still owed. Cancelled bills and payments do not count.
import { and, count, eq, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { invoices, openingBalances, payments } from "../db/schema/index.js";
import { formatPaise } from "../core/money.js";
import { AppError } from "../utils/AppError.js";
import { duesFor } from "./account.service.js";
import { deleteContact, getContact } from "./contact.service.js";

export type ContactUsage = {
  saleBills: number; // active
  purchaseBills: number; // active
  payments: number; // active receipts and supplier payments
  openings: number; // opening balances (one per side)
  owesYou: number; // paise, customer side
  youOwe: number; // paise, supplier side
  inUse: boolean;
};

/** count(case when column = value then 1 end): counts only rows where it matches. */
const sqlIf = (col: typeof invoices.docType, value: string) => sql`case when ${col} = ${value} then 1 end`;

/** ₹52,920 or ₹52,920.50 */
const rupees = (p: number) => `₹${formatPaise(p).replace(/\.00$/, "")}`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export async function contactUsage(businessId: string, contactId: string): Promise<ContactUsage> {
  await getContact(businessId, contactId);
  const [[bills], [pays], [opens], dues] = await Promise.all([
    db
      .select({
        sale: count(sqlIf(invoices.docType, "sale")),
        purchase: count(sqlIf(invoices.docType, "purchase")),
      })
      .from(invoices)
      .where(and(eq(invoices.businessId, businessId), eq(invoices.billedToContactId, contactId), eq(invoices.status, "active"))),
    db
      .select({ n: count() })
      .from(payments)
      .where(and(eq(payments.businessId, businessId), eq(payments.contactId, contactId), eq(payments.status, "active"))),
    db
      .select({ n: count() })
      .from(openingBalances)
      .where(and(eq(openingBalances.businessId, businessId), eq(openingBalances.contactId, contactId))),
    duesFor(businessId, [contactId]),
  ]);
  const d = dues.get(contactId);
  const saleBills = bills?.sale ?? 0;
  const purchaseBills = bills?.purchase ?? 0;
  const n = pays?.n ?? 0;
  const openings = opens?.n ?? 0;
  return {
    saleBills,
    purchaseBills,
    payments: n,
    openings,
    owesYou: d?.owed ?? 0,
    youOwe: d?.supplierOwed ?? 0,
    inUse: saleBills + purchaseBills + n + openings > 0,
  };
}

/** "VISHAL GARMENTS has 12 bills and owes ₹52,920 — can't delete." */
export function inUseMessage(name: string, u: ContactUsage): string {
  const bills = u.saleBills + u.purchaseBills;
  const has = [bills > 0 ? plural(bills, "bill") : "", u.payments > 0 ? plural(u.payments, "payment") : "", u.openings > 0 ? "an opening balance" : ""].filter(Boolean);
  const money = [u.owesYou > 0 ? `owes ${rupees(u.owesYou)}` : "", u.youOwe > 0 ? `you owe them ${rupees(u.youOwe)}` : ""].filter(Boolean);
  const parts = [`has ${has.join(", ").replace(/, ([^,]*)$/, " and $1")}`, ...money];
  const said = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${name} ${said} — can't delete.`;
}

/** DELETE /contacts/:id: refused with 409 CONTACT_IN_USE while any active bill or payment exists. */
export async function deleteContactIfUnused(businessId: string, contactId: string): Promise<void> {
  const contact = await getContact(businessId, contactId);
  const u = await contactUsage(businessId, contactId);
  if (u.inUse) throw new AppError(409, "CONTACT_IN_USE", inUseMessage(contact.name, u));
  await deleteContact(businessId, contactId);
}
