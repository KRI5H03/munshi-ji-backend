import { sql } from "drizzle-orm";
import { uuid, pgTable, bigint, date, timestamp, uniqueIndex, check } from "drizzle-orm/pg-core";
import { businesses } from "./businesses.js";
import { contacts } from "./contacts.js";
import { users } from "./users.js";
import { accountSide } from "./enum.js";

// What was already owed BEFORE the "as on" day starts, from the old books. At most one per party per side.
// The owner can correct it, so it is not a ledger_entries row: the statement adds it (account.service.ts).
export const openingBalances = pgTable(
  "opening_balances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    side: accountSide("side").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(), // paise
    asOn: date("as_on", { mode: "string" }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("opening_balances_amount_positive", sql`${table.amount} > 0`),
    uniqueIndex("opening_balances_party_side_uq").on(table.businessId, table.contactId, table.side),
  ],
);
