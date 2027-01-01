// What the Customers list can be sorted by, worked out in SQL for every party of the firm, so the
// order holds across pages. The money must match duesFor (account.service), which fills in the
// amounts of the page shown; tests/integration/contact-sort.test.ts compares the two.
import { and, between, count, eq, inArray, sql } from "drizzle-orm";
import { contacts, invoices, openingBalances, payments } from "../db/schema/index.js";
import { db } from "../db/connection.js";
import { monthRange, todayInIndia } from "../core/payments.js";

const sum = (x: unknown) => sql<string>`coalesce(sum(${x}), 0)`;

/**
 * Active bills dated this month, per party: sale bills on the Customers tab, purchases on the
 * Suppliers tab, both together on All.
 */
export function billsThisMonth(businessId: string, filter: "all" | "customers" | "suppliers", today = todayInIndia()) {
  const { from, to } = monthRange(today);
  const types: ("sale" | "purchase")[] = filter === "customers" ? ["sale"] : filter === "suppliers" ? ["purchase"] : ["sale", "purchase"];
  return db
    .select({ contactId: invoices.billedToContactId, n: count().as("bills_n") })
    .from(invoices)
    .where(and(eq(invoices.businessId, businessId), eq(invoices.status, "active"), inArray(invoices.docType, types), between(invoices.date, from, to)))
    .groupBy(invoices.billedToContactId)
    .as("month_bills");
}

/**
 * Paise still owed on one side: opening balance + active bills - active payments (and kasar).
 * Never below 0: an advance is not a debt. 0 when the party does not have that side.
 */
export function owedOn(businessId: string, side: "customer" | "supplier") {
  const customer = side === "customer";
  const billed = db
    .select({ v: sum(invoices.grandTotal) })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        eq(invoices.billedToContactId, contacts.id),
        eq(invoices.docType, customer ? "sale" : "purchase"),
        eq(invoices.status, "active"),
      ),
    );
  const paid = db
    .select({ v: sum(sql`${payments.amount} + ${payments.kasar}`) })
    .from(payments)
    .where(
      and(
        eq(payments.businessId, businessId),
        eq(payments.contactId, contacts.id),
        eq(payments.direction, customer ? "received" : "paid"),
        eq(payments.status, "active"),
      ),
    );
  const opening = db
    .select({ v: sum(openingBalances.amount) })
    .from(openingBalances)
    .where(and(eq(openingBalances.businessId, businessId), eq(openingBalances.contactId, contacts.id), eq(openingBalances.side, side)));
  return sql`case when ${contacts.contactType} in (${side}, 'both') then greatest(0, (${billed}) + (${opening}) - (${paid})) else 0 end`;
}
