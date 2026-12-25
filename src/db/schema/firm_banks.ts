import { sql } from "drizzle-orm";
import { uuid, pgTable, text, char, boolean, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { businesses } from "./businesses.js";

// The firm's own banks. UPI, bank and cheque payments pick one; one of them prints on bills.
// Deleting only hides it: old payments still show its name.
export const firmBanks = pgTable(
  "firm_banks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    name: text("name").notNull(),
    branch: text("branch"),
    accountNo: text("account_no"),
    ifsc: char("ifsc", { length: 11 }),
    printOnBills: boolean("print_on_bills").notNull().default(false),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("firm_banks_business_idx").on(table.businessId),
    uniqueIndex("firm_banks_one_printed_uq")
      .on(table.businessId)
      .where(sql`${table.printOnBills} and ${table.deletedAt} is null`),
  ],
);
