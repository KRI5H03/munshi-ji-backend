import { sql } from "drizzle-orm";
import { uuid, pgTable, bigint, date, timestamp, uniqueIndex, check } from "drizzle-orm/pg-core";
import { businesses } from "./businesses.js";
import { users } from "./users.js";

// GST credit the firm already had when the 1st of `month` starts, from the old books. At most one per firm.
// "GST to pay" starts from this month; bills before it are not counted there.
export const gstOpeningCredits = pgTable(
  "gst_opening_credits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    month: date("month", { mode: "string" }).notNull(), // always the 1st
    cgst: bigint("cgst", { mode: "number" }).notNull(), // paise
    sgst: bigint("sgst", { mode: "number" }).notNull(),
    igst: bigint("igst", { mode: "number" }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("gst_opening_credits_first_of_month", sql`extract(day from ${table.month}) = 1`),
    check("gst_opening_credits_not_negative", sql`${table.cgst} >= 0 and ${table.sgst} >= 0 and ${table.igst} >= 0`),
    uniqueIndex("gst_opening_credits_firm_uq").on(table.businessId),
  ],
);
